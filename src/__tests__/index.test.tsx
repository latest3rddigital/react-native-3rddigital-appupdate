// Marks this file as a module, so its names stay out of the global scope.
export {};

const mockFiles: Record<string, string> = {};
let mockCurrentVersion = 0;
const mockGet = jest.fn();
const mockPost = jest.fn();
const mockDownload = jest.fn();
const mockHide = jest.fn();
const mockReset = jest.fn();
const mockWrite = jest.fn();
const mockShowMessage = jest.fn();
const mockFetch = jest.fn();

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    get: (...args: any[]) => mockGet(...args),
    post: (...args: any[]) => mockPost(...args),
  },
}));
jest.mock('react-native-blob-util', () => ({
  __esModule: true,
  default: {
    config: () => ({ fetch: (...args: any[]) => mockFetch(...args) }),
    fs: {
      dirs: { CacheDir: '/cache', DocumentDir: '/docs' },
      exists: async (path: string) => path in mockFiles,
      readFile: async (path: string) => mockFiles[path],
      writeFile: async (path: string, data: string) => {
        mockFiles[path] = await mockWrite(data);
      },
      unlink: async (path: string) => {
        delete mockFiles[path];
      },
    },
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
jest.mock('react-native-ota-hot-update', () => ({
  __esModule: true,
  default: {
    getCurrentVersion: async () => mockCurrentVersion,
    downloadBundleUri: (...args: any[]) => mockDownload(...args),
    resetApp: () => mockReset(),
  },
}));
jest.mock('../AppLoader', () => ({
  AppLoader: {
    show: jest.fn(),
    hide: () => mockHide(),
    updateProgress: jest.fn(),
  },
}));
jest.mock('../AppAlertDialog', () => ({
  AppAlertDialog: { showMessage: (...args: any[]) => mockShowMessage(...args) },
}));

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
let now = 1_700_000_000_000;

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

// A fresh module registry stands in for a new app launch; mockFiles persists.
const openApp = (options: object = {}) => {
  let check: () => Promise<any>;
  jest.isolateModules(() => {
    const { checkOTAUpdate } = require('../checkOTAUpdate');
    check = async () => {
      let result: any;
      // Not awaited: a download or dialog may still be open.
      checkOTAUpdate({
        key: 'key',
        iosPackage: 'ios',
        androidPackage: 'android',
        baseUrl: 'https://example.com/',
        apiKey: 'api-key',
        restartDelay: 5,
        ...options,
      }).then((value: any) => {
        result = value;
      });
      await flush();
      return result;
    };
  });
  return check!;
};

const serveBundle = (version: number, forceUpdate = true) => {
  const bundle = {
    version,
    forceUpdate,
    url: 'https://x/y.zip',
    bundleId: 'b',
  };
  mockGet.mockResolvedValue({ data: { ios: bundle, android: bundle } });
};

const failDownload = async (_: any, __: any, ___: any, option: any) =>
  option.updateFail('A TLS error caused the secure connection to fail.');
const installBundle = async (_: any, __: any, ___: any, option: any) =>
  option.updateSuccess();

beforeEach(() => {
  jest.resetAllMocks();
  mockCurrentVersion = 0;
  Object.keys(mockFiles).forEach((path) => delete mockFiles[path]);
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockPost.mockResolvedValue({});
  mockShowMessage.mockReturnValue(true);
  mockWrite.mockImplementation(async (data: string) => data);
  serveBundle(1);
});

it('does not retry a failed update on every check', async () => {
  mockDownload.mockImplementation(failDownload);

  const check = openApp();
  await check();
  await check();
  await check();
  expect(mockDownload).toHaveBeenCalledTimes(1);

  now += 15 * MINUTE;
  await openApp()();
  expect(mockDownload).toHaveBeenCalledTimes(2);
});

it('hides the loader even when the failure report never completes', async () => {
  mockDownload.mockImplementation(failDownload);
  mockPost.mockReturnValue(new Promise(() => {}));

  await openApp()();
  expect(mockHide).toHaveBeenCalledTimes(1);
});

it('treats a rejected download call as a failure', async () => {
  mockDownload.mockRejectedValue(new Error('native error'));

  const check = openApp();
  await check();
  await check();
  expect(JSON.parse(mockPost.mock.calls[0][1].error).message).toBe(
    'native error'
  );
  expect(mockHide).toHaveBeenCalledTimes(1);
  expect(mockDownload).toHaveBeenCalledTimes(1);
});

it('runs only one download for overlapping checks', async () => {
  mockDownload.mockReturnValue(new Promise(() => {}));

  const check = openApp();
  await Promise.all([check(), check()]);
  await check();
  expect(mockDownload).toHaveBeenCalledTimes(1);
});

it('does not prompt again after a confirmed update fails', async () => {
  serveBundle(1, false);
  mockDownload.mockImplementation(failDownload);

  const check = openApp();
  await check();
  mockShowMessage.mock.calls[0][0].onConfirm();
  await flush();
  await check();
  expect(mockShowMessage).toHaveBeenCalledTimes(1);
});

describe('when downloads keep failing', () => {
  beforeEach(() => {
    mockDownload.mockImplementation(failDownload);
  });

  const downloadsAfter = async (wait: number, options?: object) => {
    now += wait;
    await openApp(options)();
    return mockDownload.mock.calls.length;
  };

  it('waits longer after each failure, across app kills', async () => {
    expect(await downloadsAfter(0)).toBe(1);
    expect(await downloadsAfter(0)).toBe(1);
    expect(await downloadsAfter(15 * MINUTE - 1)).toBe(1);
    expect(await downloadsAfter(1)).toBe(2);
    expect(await downloadsAfter(HOUR - 1)).toBe(2);
    expect(await downloadsAfter(1)).toBe(3);
    expect(await downloadsAfter(6 * HOUR - 1)).toBe(3);
    expect(await downloadsAfter(1)).toBe(4);
    expect(await downloadsAfter(6 * HOUR)).toBe(5);
  });

  it('tries a new bundle right away', async () => {
    expect(await downloadsAfter(0)).toBe(1);
    serveBundle(2);
    expect(await downloadsAfter(0)).toBe(2);
  });

  it('uses the retry delays and limit passed by the app', async () => {
    const options = {
      retryOptions: { retryDelays: [1000], maxDownloadAttempts: 2 },
    };
    expect(await downloadsAfter(0, options)).toBe(1);
    expect(await downloadsAfter(999, options)).toBe(1);
    expect(await downloadsAfter(1, options)).toBe(2);
    expect(await downloadsAfter(1000 * HOUR, options)).toBe(2);
  });

  it('keeps the defaults for options that are left out', async () => {
    const options = { retryOptions: { retryDelays: undefined } };
    expect(await downloadsAfter(0, options)).toBe(1);
    expect(await downloadsAfter(0, options)).toBe(1);
  });

  it('retries on every app open when there are no delays', async () => {
    const options = { retryOptions: { retryDelays: [] } };
    expect(await downloadsAfter(0, options)).toBe(1);
    expect(await downloadsAfter(0, options)).toBe(2);
  });

  it('counts an app kill during the download as a failure', async () => {
    mockDownload.mockReturnValue(new Promise(() => {}));
    expect(await downloadsAfter(0)).toBe(1);
    expect(await downloadsAfter(0)).toBe(1);
  });

  it('starts the delay when the download fails, not when it starts', async () => {
    mockDownload.mockImplementation(async (...args: any[]) => {
      now += HOUR;
      args[3].updateFail('timeout');
    });
    expect(await downloadsAfter(0)).toBe(1);
    expect(await downloadsAfter(0)).toBe(1);
  });

  it('forgets earlier failures after an install', async () => {
    await openApp()();
    now += HOUR;
    mockDownload.mockImplementation(installBundle);
    await openApp({ restartAfterInstall: false })();
    expect(mockFiles['/docs/ota-download-attempts.json']).toBeUndefined();
  });

  it('does not download when the attempt cannot be saved', async () => {
    mockWrite.mockRejectedValue(new Error('No space left on device'));
    expect(await downloadsAfter(0)).toBe(0);
    expect(mockHide).toHaveBeenCalledTimes(1);
  });
});

it('finishes a manual-reload install even when the success report hangs', async () => {
  mockDownload.mockImplementation(installBundle);
  mockPost.mockReturnValue(new Promise(() => {}));
  const onUpdateInstalled = jest.fn();

  await openApp({
    restartAfterInstall: false,
    onUpdateInstalled,
    timeoutOptions: { request: 50 },
  })();
  expect(onUpdateInstalled).not.toHaveBeenCalled();
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(mockHide).toHaveBeenCalledTimes(1);
  expect(onUpdateInstalled).toHaveBeenCalledTimes(1);
  expect(mockReset).not.toHaveBeenCalled();
});

it.each([
  ['the default', undefined, 15000],
  ['a custom', { request: 5000 }, 5000],
])('applies %s timeout to API requests', async (_name, timeoutOptions, ms) => {
  mockDownload.mockImplementation(failDownload);
  await openApp({ timeoutOptions })();
  expect(mockGet.mock.calls[0][1].timeout).toBe(ms);
  expect(mockPost.mock.calls[0][2].timeout).toBe(ms);
});

it('waits for the next app open by default, also for a newer bundle', async () => {
  mockDownload.mockImplementation(failDownload);
  const check = openApp();
  await check();
  now += 1000 * HOUR;
  serveBundle(2);
  expect(await check()).toMatchObject({ reason: 'waitingToRetry' });
  expect(mockDownload).toHaveBeenCalledTimes(1);

  await openApp()();
  expect(mockDownload).toHaveBeenCalledTimes(2);
});

describe('with retryInSameSession', () => {
  const retryOptions = { retryInSameSession: true };

  beforeEach(() => {
    mockDownload.mockImplementation(failDownload);
  });

  it('downloads once when an overlapping check fails first', async () => {
    let answer: (value: boolean) => void;
    const shouldInstall = jest
      .fn()
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockReturnValue(true);
    const check = openApp({ retryOptions, shouldInstall });
    await check();
    expect(await check()).toMatchObject({ status: 'failed' });
    answer!(true);
    await flush();
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });

  it('does not reinstall what an overlapping check installed', async () => {
    mockDownload.mockImplementation(async (...args: any[]) => {
      mockCurrentVersion = 1;
      args[3].updateSuccess();
    });
    let answer: (value: boolean) => void;
    const shouldInstall = jest
      .fn()
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockReturnValue(true);
    const check = openApp({ shouldInstall, restartAfterInstall: false });
    await check();
    expect(await check()).toMatchObject({ status: 'installed' });
    answer!(true);
    await flush();
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });

  it('saves the failure before it returns', async () => {
    const check = openApp({ retryOptions });
    let finishWrite: () => void;
    mockWrite.mockImplementationOnce(async (data: string) => data);
    mockWrite.mockImplementationOnce(
      (data: string) =>
        new Promise((resolve) => (finishWrite = () => resolve(data)))
    );
    expect(await check()).toBeUndefined();
    expect(mockHide).toHaveBeenCalledTimes(1);
    serveBundle(2);
    expect(await check()).toMatchObject({ reason: 'inProgress' });
    finishWrite!();
    await flush();
    expect(await check()).toMatchObject({ status: 'failed' });
  });

  it('tries again once the wait is over', async () => {
    const check = openApp({ retryOptions });
    await check();
    now += 15 * MINUTE - 1;
    expect(await check()).toMatchObject({ reason: 'waitingToRetry' });
    now += 1;
    expect(await check()).toMatchObject({ status: 'failed' });
    now += 15 * MINUTE;
    expect(await check()).toMatchObject({ reason: 'waitingToRetry' });
    expect(mockDownload).toHaveBeenCalledTimes(2);
  });

  it('tries a newer bundle right away', async () => {
    const check = openApp({ retryOptions, restartAfterInstall: false });
    await check();
    serveBundle(2);
    mockDownload.mockImplementation(installBundle);
    expect(await check()).toMatchObject({
      status: 'installed',
      update: { version: 2 },
    });
  });

  it('waits even when the attempt cannot be saved', async () => {
    mockWrite.mockRejectedValue(new Error('No space left on device'));
    const check = openApp({ retryOptions });
    expect(await check()).toMatchObject({ status: 'failed' });
    expect(await check()).toMatchObject({ reason: 'waitingToRetry' });
    now += 15 * MINUTE;
    expect(await check()).toMatchObject({ status: 'failed' });
  });

  it('retries only on the next app open when there are no delays', async () => {
    const check = openApp({
      retryOptions: { ...retryOptions, retryDelays: [] },
    });
    await check();
    now += 1000 * HOUR;
    await check();
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });
});

describe('the result', () => {
  const update = {
    bundleId: 'b',
    version: 1,
    appVersion: '1.0.0',
    forceUpdate: true,
  };

  it('is upToDate when there is nothing newer', async () => {
    mockCurrentVersion = 1;
    expect(await openApp()()).toEqual({ status: 'upToDate' });
  });

  it('is checkFailed when the API request fails', async () => {
    const error = new Error('Network Error');
    mockGet.mockRejectedValue(error);
    expect(await openApp()()).toEqual({ status: 'checkFailed', error });
  });

  it('is failed with the error when the download fails', async () => {
    mockDownload.mockImplementation(failDownload);
    expect(await openApp()()).toEqual({
      status: 'failed',
      update,
      error: 'A TLS error caused the secure connection to fail.',
    });
  });

  it('is installed after onUpdateInstalled was called', async () => {
    mockDownload.mockImplementation(installBundle);
    const onUpdateInstalled = jest.fn(() => {
      throw new Error('app bug');
    });
    const check = openApp({ restartAfterInstall: false, onUpdateInstalled });
    expect(await check()).toEqual({ status: 'installed', update });
    expect(onUpdateInstalled).toHaveBeenCalledTimes(1);
  });

  it('is skipped while another update is running', async () => {
    mockDownload.mockReturnValue(new Promise(() => {}));
    const check = openApp();
    expect(await check()).toBeUndefined();
    expect(await check()).toMatchObject({
      status: 'skipped',
      reason: 'inProgress',
    });
  });

  it('follows the choice in the update dialog', async () => {
    serveBundle(1, false);
    mockDownload.mockImplementation(installBundle);
    const results: any[] = [];
    jest.isolateModules(() => {
      const { checkOTAUpdate } = require('../checkOTAUpdate');
      for (let i = 0; i < 2; i++) {
        checkOTAUpdate({ restartAfterInstall: false }).then((value: any) =>
          results.push(value)
        );
      }
    });
    await flush();
    expect(results).toMatchObject([{ status: 'skipped', reason: 'replaced' }]);

    mockShowMessage.mock.calls[1][0].onConfirm();
    await flush();
    expect(results[1]).toMatchObject({ status: 'installed' });
  });

  it('is cancelled when the user declines, who can be asked again', async () => {
    serveBundle(1, false);
    mockShowMessage.mockImplementation((options) => {
      setImmediate(options.onCancel);
      return true;
    });
    const check = openApp();
    expect(await check()).toMatchObject({ status: 'cancelled' });
    expect(await check()).toMatchObject({ status: 'cancelled' });
  });

  it('is checkFailed when there is no OTAProvider for the dialog', async () => {
    serveBundle(1, false);
    mockShowMessage.mockReturnValue(false);
    expect(await openApp()()).toMatchObject({ status: 'checkFailed' });
  });
});

describe('shouldInstall', () => {
  it('can skip a version', async () => {
    mockDownload.mockImplementation(installBundle);
    const shouldInstall = jest.fn(async ({ version }) => version !== 1);
    const check = openApp({ shouldInstall, restartAfterInstall: false });

    expect(await check()).toMatchObject({
      status: 'skipped',
      reason: 'shouldInstall',
    });
    expect(mockDownload).not.toHaveBeenCalled();

    serveBundle(2);
    expect(await check()).toMatchObject({ status: 'installed' });
  });

  it('is not asked while the bundle is waiting to be retried', async () => {
    mockDownload.mockImplementation(failDownload);
    const shouldInstall = jest.fn(() => true);
    const check = openApp({ shouldInstall });
    await check();
    await check();
    expect(shouldInstall).toHaveBeenCalledTimes(1);
  });
});

it('reports the success before onUpdateInstalled and the reload', async () => {
  mockDownload.mockImplementation(installBundle);
  let finishReport: (value: object) => void;
  mockPost.mockReturnValue(
    new Promise((resolve) => {
      finishReport = resolve;
    })
  );
  const onUpdateInstalled = jest.fn();

  await openApp({ onUpdateInstalled })();
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(onUpdateInstalled).not.toHaveBeenCalled();
  expect(mockReset).not.toHaveBeenCalled();

  finishReport!({});
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(onUpdateInstalled).toHaveBeenCalledTimes(1);
  expect(mockReset).toHaveBeenCalledTimes(1);
});

describe('download stall timeout', () => {
  const wait = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const options = { timeoutOptions: { downloadStall: 100 } };
  const mockCancel = jest.fn();
  let finishDownload: () => void;

  // Runs the download like react-native-ota-hot-update does.
  beforeEach(() => {
    mockFetch.mockImplementation(() => {
      let fail: (error: Error) => void;
      const task: any = new Promise<void>((resolve, reject) => {
        finishDownload = resolve;
        fail = reject;
      });
      task.cancel = () => {
        mockCancel();
        fail(new Error('canceled'));
      };
      return task;
    });
    mockDownload.mockImplementation(async (manager, url, _version, option) => {
      try {
        await manager.config({}).fetch('GET', url, {});
      } catch (error) {
        option.updateFail(error);
        return;
      }
      await wait(200); // unpacking
      option.updateSuccess();
    });
  });

  it('cancels a stalled download and reports why', async () => {
    await openApp(options)();
    await wait(300);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(mockHide).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mockPost.mock.calls[0][1].error).message).toContain(
      'Download stalled'
    );
  });

  it('does not cancel while data arrives or while unpacking', async () => {
    await openApp({ ...options, restartAfterInstall: false })();
    for (let i = 0; i < 6; i++) {
      await wait(40);
      mockDownload.mock.calls[0][3].progress('1', '10');
    }
    finishDownload();
    await wait(300);
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockPost.mock.calls[0][1].status).toBe('success');
  });

  it('can be disabled', async () => {
    await openApp({ timeoutOptions: { downloadStall: 0 } })();
    await wait(200);
    expect(mockCancel).not.toHaveBeenCalled();
  });
});

describe('when an installed bundle is lost after the reload', () => {
  // getCurrentVersion stays 0, as it does after a native rollback.
  beforeEach(() => {
    mockDownload.mockImplementation(installBundle);
  });

  const waitForReload = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('reloads once and then stays on the current bundle', async () => {
    for (let launch = 0; launch < 5; launch++) {
      await openApp()();
      await waitForReload();
    }
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockReset).toHaveBeenCalledTimes(1);
    expect(await openApp()()).toMatchObject({ reason: 'notStayingActive' });
  });

  it('retries once after the cooldown, then waits for a new bundle', async () => {
    for (let launch = 0; launch < 5; launch++) {
      await openApp()();
      await waitForReload();
      now += HOUR;
    }
    expect(mockDownload).toHaveBeenCalledTimes(2);

    serveBundle(2);
    await openApp()();
    await waitForReload();
    expect(mockDownload).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('No space left on device'))],
    ['is silently truncated', async () => ''],
  ])('does not reload when saving the record %s', async (_name, write) => {
    // The first write is the download record; the second is the install record.
    mockWrite.mockImplementationOnce(async (data: string) => data);
    mockWrite.mockImplementation(write);

    const check = openApp();
    await check();
    await check();
    await waitForReload();
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockReset).not.toHaveBeenCalled();
    expect(mockHide).toHaveBeenCalledTimes(1);
  });

  it('uses the install limit and delay passed by the app', async () => {
    const options = {
      retryOptions: { maxInstallAttempts: 3, reinstallDelay: 1000 },
    };
    for (let launch = 0; launch < 5; launch++) {
      await openApp(options)();
      await waitForReload();
      now += 1000;
    }
    expect(mockDownload).toHaveBeenCalledTimes(3);
  });

  it('does not count old installs against a bundle that ran fine', async () => {
    const launch = async () => {
      await openApp()();
      await waitForReload();
      now += HOUR;
    };

    await launch();
    mockCurrentVersion = 1;
    await launch();
    expect(mockDownload).toHaveBeenCalledTimes(1);

    mockCurrentVersion = 0;
    await launch();
    await launch();
    await launch();
    expect(mockDownload).toHaveBeenCalledTimes(3);
  });

  it('skips once and recovers when the record is corrupt', async () => {
    mockFiles['/docs/ota-install-attempts.json'] = '{"id":';

    await openApp()();
    expect(mockDownload).not.toHaveBeenCalled();
    await openApp()();
    await waitForReload();
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });
});
