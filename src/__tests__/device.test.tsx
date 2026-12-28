// Runs checkOTAUpdate with the real react-native-ota-hot-update JS. Only the native
// side is simulated, including its rollback of a bundle that crashes on launch.
export {};

// React Native provides this; the library's unused Git feature needs it to load.
(globalThis as any).FileReader = class {};

const HOUR = 60 * 60 * 1000;
const mockPost = jest.fn();
let mockPhone: any;
let mockServed: { version: number; url: string } | null;
let now = 1_700_000_000_000;

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    get: async () => {
      if (!mockServed) throw new Error('Network Error');
      const bundle = { ...mockServed, bundleId: 'b' + mockServed.version };
      const data = { ...bundle, forceUpdate: true, appVersion: '1.0.0' };
      return { data: { ios: data, android: data } };
    },
    post: (...args: any[]) => mockPost(...args),
  },
}));
jest.mock('react-native-device-info', () => ({
  __esModule: true,
  default: {
    getVersion: () => '1.0.0',
    getBuildNumber: () => '1',
    getModel: () => 'model',
    getBrand: () => 'brand',
    getSystemName: () => 'iOS',
    getSystemVersion: () => '1',
  },
}));
jest.mock('react-native-blob-util', () => ({
  __esModule: true,
  default: {
    config: () => ({
      fetch: (_method: string, url: string) => {
        mockPhone.downloads += 1;
        const task: any = mockPhone.network
          ? Promise.resolve({ path: () => url })
          : Promise.reject(new Error('A TLS error occurred'));
        task.progress = () => task;
        task.cancel = () => {};
        return task;
      },
    }),
    fs: {
      dirs: { CacheDir: '/cache', DocumentDir: '/docs', LibraryDir: '/lib' },
      exists: async (path: string) => path in mockPhone.files,
      readFile: async (path: string) => mockPhone.files[path],
      writeFile: async (path: string, data: string) => {
        if (mockPhone.diskFull) throw new Error('No space left on device');
        mockPhone.files[path] = data;
      },
      unlink: async (path: string) => {
        delete mockPhone.files[path];
      },
    },
  },
}));

const flush = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};
const statuses = () => mockPost.mock.calls.map((call) => call[1].status);

const launch = async (options: object = {}) => {
  // The native library resets a lost bundle to the one in the store build.
  if (mockPhone.crashing.includes(mockPhone.version)) mockPhone.version = 0;

  let check: () => Promise<any>;
  jest.isolateModules(() => {
    const { NativeModules } = require('react-native');
    NativeModules.OtaHotUpdate = {
      getCurrentVersion: async () => String(mockPhone.version),
      setCurrentVersion: async () => true,
      setupBundlePath: async (path: string, _ext: any, version: number) => {
        if (path.includes('corrupt')) throw new Error('File unzip failed');
        mockPhone.version = version;
        return true;
      },
      restart: () => {
        mockPhone.reloads += 1;
      },
    };
    const { checkOTAUpdate } = require('../checkOTAUpdate');
    check = () =>
      checkOTAUpdate({ baseUrl: '', restartDelay: 1, ...options } as any);
  });

  const result = await check!();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await flush();
  return { result, check: check! };
};

beforeEach(() => {
  mockPhone = {
    version: 0,
    files: {},
    crashing: [],
    network: true,
    diskFull: false,
    downloads: 0,
    reloads: 0,
  };
  mockServed = { version: 1, url: 'https://x/bundle.zip' };
  mockPost.mockReset().mockResolvedValue({});
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

it('installs once, reloads once and stays up to date', async () => {
  expect((await launch()).result.status).toBe('installed');
  expect((await launch()).result.status).toBe('upToDate');
  expect(mockPhone).toMatchObject({ version: 1, downloads: 1, reloads: 1 });
  expect(statuses()).toEqual(['success']);
});

it('does not loop when the bundle crashes on launch', async () => {
  mockPhone.crashing = [1];
  for (let i = 0; i < 10; i++) await launch();
  expect(mockPhone).toMatchObject({ downloads: 1, reloads: 1 });

  for (let i = 0; i < 10; i++) {
    now += 24 * HOUR;
    await launch();
  }
  expect(mockPhone).toMatchObject({ downloads: 2, reloads: 2 });

  mockServed = { version: 2, url: 'https://x/fixed.zip' };
  expect((await launch()).result.status).toBe('installed');
  expect((await launch()).result.status).toBe('upToDate');
});

it.each([
  ['the network fails', () => (mockPhone.network = false), 'TLS error'],
  ['the zip is corrupt', () => (mockServed!.url = 'corrupt'), 'unzip failed'],
  ['storage is full', () => (mockPhone.diskFull = true), 'No space left'],
])('never reloads and reports why when %s', async (_name, fail, reason) => {
  fail();
  for (let i = 0; i < 5; i++) await launch();
  expect(mockPhone).toMatchObject({ version: 0, reloads: 0 });
  expect(mockPhone.downloads).toBeLessThanOrEqual(1);
  expect(JSON.parse(mockPost.mock.calls[0][1].error).message).toContain(reason);
});

it('recovers in the same session with retryInSameSession', async () => {
  const options = {
    restartAfterInstall: false,
    retryOptions: { retryInSameSession: true, retryDelays: [24 * HOUR] },
  };
  mockPhone.network = false;
  const { result, check } = await launch(options);
  expect(result).toMatchObject({ status: 'failed', update: { version: 1 } });

  mockPhone.network = true;
  now += 24 * HOUR - 1;
  expect(await check()).toMatchObject({ reason: 'waitingToRetry' });
  now += 1;
  expect(await check()).toMatchObject({ status: 'installed' });
});

it('installs a newer version in the same session', async () => {
  mockPhone.network = false;
  const { check } = await launch({
    restartAfterInstall: false,
    retryOptions: { retryInSameSession: true },
  });

  mockPhone.network = true;
  mockServed = { version: 2, url: 'https://x/fixed.zip' };
  expect(await check()).toMatchObject({
    status: 'installed',
    update: { version: 2 },
  });
  expect(mockPhone.version).toBe(2);
});

it('returns checkFailed while offline and works again afterwards', async () => {
  const server = mockServed;
  mockServed = null;
  const { result, check } = await launch();
  expect(result.status).toBe('checkFailed');
  mockServed = server;
  expect((await check()).status).toBe('installed');
});
