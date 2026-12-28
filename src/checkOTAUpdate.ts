import axios from 'axios';
import { Platform } from 'react-native';
import ReactNativeBlobUtil from 'react-native-blob-util';
import DeviceInfo from 'react-native-device-info';
import hotUpdate from 'react-native-ota-hot-update';
import { AppAlertDialog, type DialogOptions } from './AppAlertDialog';
import { AppLoader, type LoaderOptions } from './AppLoader';

export type OTAUpdateProps = {
  key: string;
  iosPackage: string;
  androidPackage: string;
  loaderOptions?: LoaderOptions;
  dialogOptions?: Omit<DialogOptions, 'onConfirm' | 'onCancel'>;
  baseUrl: string;
  apiKey: string;
  restartAfterInstall?: boolean;
  restartDelay?: number;
  onUpdateInstalled?: (state: OTAUpdateSuccessState) => void;
  retryOptions?: RetryOptions;
  timeoutOptions?: TimeoutOptions;
  /**
   * Called when an update is about to be installed (or offered to the user). Return
   * false to leave it alone for now, for example to skip one version.
   */
  shouldInstall?: (update: OTAUpdateInfo) => boolean | Promise<boolean>;
};

export type OTAUpdateInfo = {
  bundleId: string;
  version: number;
  appVersion: string;
  forceUpdate: boolean;
};

/**
 * - `inProgress`: another call is already installing an update.
 * - `replaced`: a later call showed its own update dialog.
 * - `waitingToRetry`: an update failed. It waits for the retry delay or the next app
 *   open, or reached its limit.
 * - `notStayingActive`: it was installed but is not active, e.g. because it crashes.
 * - `shouldInstall`: the app's `shouldInstall` returned false.
 */
export type OTAUpdateSkipReason =
  | 'inProgress'
  | 'replaced'
  | 'waitingToRetry'
  | 'notStayingActive'
  | 'shouldInstall';

export type OTAUpdateResult =
  | { status: 'upToDate' }
  | { status: 'checkFailed'; error: unknown }
  | { status: 'skipped'; update: OTAUpdateInfo; reason: OTAUpdateSkipReason }
  | { status: 'cancelled' | 'installed'; update: OTAUpdateInfo }
  | { status: 'failed'; update: OTAUpdateInfo; error: unknown };

export type RetryOptions = {
  /**
   * After a failure, `checkOTAUpdate` skips every update until the next app open.
   * Set this to true to only wait for `retryDelays`, and to install a newer bundle
   * right away, while the app stays open. Defaults to false.
   */
  retryInSameSession?: boolean;
  /**
   * Milliseconds to wait before downloading the same bundle again after its 1st,
   * 2nd, 3rd... failure. The last value repeats. Use `[]` to retry once per app
   * open. Defaults to 15 minutes, 1 hour, 6 hours.
   */
  retryDelays?: number[];
  /**
   * Failed downloads (at least 1) after which a bundle is skipped until a new bundle
   * or native build is released. Defaults to no limit.
   */
  maxDownloadAttempts?: number;
  /**
   * Times (at least 1) the same bundle may be installed when it does not stay active,
   * for example because it crashes on launch. Defaults to 2.
   */
  maxInstallAttempts?: number;
  /** Milliseconds to wait before installing such a bundle again. Defaults to 1 hour. */
  reinstallDelay?: number;
};

export type TimeoutOptions = {
  /** Milliseconds allowed for each API request. 0 disables it. Defaults to 15 seconds. */
  request?: number;
  /**
   * Milliseconds a download may go without receiving data before it is cancelled.
   * 0 disables it. Defaults to 60 seconds.
   */
  downloadStall?: number;
};

export type OTAUpdateSuccessState = {
  bundleId: string;
  version: number;
  appVersion: string;
  installedAt: string;
};

const OTA_UPDATE_SUCCESS_FILE = `${ReactNativeBlobUtil.fs.dirs.CacheDir}/ota-update-success.json`;

const getOTAFilePath = () => {
  const dir = ReactNativeBlobUtil.fs.dirs.CacheDir;
  if (!dir) return null;
  return `${dir}/ota-update-success.json`;
};

const persistOTAUpdateSuccessState = async (state: OTAUpdateSuccessState) => {
  try {
    const filePath = getOTAFilePath();
    if (!filePath) {
      console.error('OTA: Could not determine file path - CacheDir is null');
      return;
    }
    await ReactNativeBlobUtil.fs.writeFile(
      filePath,
      JSON.stringify(state),
      'utf8'
    );
  } catch (error) {
    console.warn('Failed to persist OTA update success state:', error);
  }
};

const readOTAUpdateSuccessState = async () => {
  try {
    const exists = await ReactNativeBlobUtil.fs.exists(OTA_UPDATE_SUCCESS_FILE);

    if (!exists) {
      return null;
    }

    const content = await ReactNativeBlobUtil.fs.readFile(
      OTA_UPDATE_SUCCESS_FILE,
      'utf8'
    );
    return JSON.parse(content) as OTAUpdateSuccessState;
  } catch (error) {
    console.warn('Failed to read OTA update success state:', error);
    return null;
  }
};

export const consumeOTAUpdateSuccessState = async () => {
  const state = await readOTAUpdateSuccessState();

  if (!state) {
    return null;
  }

  try {
    const exists = await ReactNativeBlobUtil.fs.exists(OTA_UPDATE_SUCCESS_FILE);

    if (exists) {
      await ReactNativeBlobUtil.fs.unlink(OTA_UPDATE_SUCCESS_FILE);
    }
  } catch (error) {
    console.warn('Failed to clear OTA update success state:', error);
  }

  return state;
};

export const reloadAppForOTAUpdate = () => {
  hotUpdate.resetApp();
};

const formatError = (error: any, url: string) => {
  if (!error) {
    return {
      message: 'Unknown error',
      code: 'UNKNOWN_ERROR',
      domain: 'OTAUpdateError',
      nativeStackIOS: [],
      userInfo: null,
      name: 'Error',
      stack: 'No Stack',
      parsedError: '{}',
      rawString: 'Unknown error',
      debugContext: {
        attemptedUrl: url,
        cacheDir: ReactNativeBlobUtil.fs.dirs.CacheDir || 'NULL',
        documentDir: ReactNativeBlobUtil.fs.dirs.DocumentDir || 'NULL',
        targetFile: getOTAFilePath() || OTA_UPDATE_SUCCESS_FILE,
      },
    };
  }

  let parsedError = error;
  let rawString = '';

  if (typeof error === 'string') {
    rawString = error;
    try {
      parsedError = JSON.parse(error);
    } catch {
      parsedError = { message: error };
    }
  } else {
    rawString = JSON.stringify(error);
  }

  const isEmptyObject =
    parsedError &&
    typeof parsedError === 'object' &&
    !Array.isArray(parsedError) &&
    Object.keys(parsedError).length === 0;

  if (isEmptyObject) {
    parsedError = {
      message:
        'An error occurred during the OTA update download. The original Error object was stringified to {} by the OTA library, losing its properties (message, stack, name are non-enumerable). Check native logs for the actual error.',
      code: 'ERROR_STRINGIFIED',
      domain: 'OTAUpdateError',
      nativeStackIOS: [],
      userInfo: {
        rawError: rawString,
        hint: 'The error was an Error object that was stringified to {} by react-native-ota-hot-update. Error properties are non-enumerable and lost during JSON.stringify.',
      },
      name: 'Error',
      stack: 'No Stack',
    };
  }

  if (typeof parsedError === 'string') {
    parsedError = {
      message: parsedError,
      code: 'STRING_ERROR',
      domain: 'OTAUpdateError',
      nativeStackIOS: [],
      userInfo: null,
      name: 'Error',
      stack: 'No Stack',
    };
  }

  const errorLog = {
    message: parsedError?.message || 'No message',
    code: parsedError?.code || 'NO_CODE',
    domain: parsedError?.domain || 'RCTErrorDomain',
    nativeStackIOS: parsedError?.nativeStackIOS || [],
    userInfo: parsedError?.userInfo || null,
    name: parsedError?.name || 'Error',
    stack: parsedError?.stack || 'No Stack',
  };

  return {
    ...errorLog,
    parsedError: JSON.stringify(parsedError),
    rawString: rawString || JSON.stringify(error),
    debugContext: {
      attemptedUrl: url,
      cacheDir: ReactNativeBlobUtil.fs.dirs.CacheDir || 'NULL',
      documentDir: ReactNativeBlobUtil.fs.dirs.DocumentDir || 'NULL',
      targetFile: getOTAFilePath() || OTA_UPDATE_SUCCESS_FILE,
    },
  };
};

// These live as long as the JS process, so they reset on the next app open.
let isUpdateInProgress = false;
// Backs up the record on disk, which cannot be saved while storage is full.
let sessionFailure: AttemptRecord | null = null;
let replaceOpenPrompt: (() => void) | null = null;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DEFAULT_REQUEST_TIMEOUT = 15 * 1000;
const DEFAULT_RETRY_DELAYS = [15 * MINUTE, HOUR, 6 * HOUR];

// Attempts are recorded on disk because a reload or app kill clears everything in
// memory, and the same version then looks new again.
type AttemptRecord = { id: string; count: number; at: number };

// Downloads that were started but have not led to an install.
const getDownloadRecordPath = () =>
  `${ReactNativeBlobUtil.fs.dirs.DocumentDir}/ota-download-attempts.json`;

// Installs, which can be lost after the reload (for example when the bundle crashes
// on launch and is rolled back natively).
const getInstallRecordPath = () =>
  `${ReactNativeBlobUtil.fs.dirs.DocumentDir}/ota-install-attempts.json`;

// The native build is included because installing a new build also resets the
// OTA version, and reinstalling the same bundle is then legitimate.
const getAttemptId = (bundleId: string, version: number) =>
  `${bundleId}|${version}|${DeviceInfo.getVersion()}|${DeviceInfo.getBuildNumber()}`;

// Throws when the record is unreadable, so that the update is skipped rather than
// started without knowing how often it was tried.
const readAttempts = async (
  path: string,
  id: string
): Promise<AttemptRecord | null> => {
  if (!(await ReactNativeBlobUtil.fs.exists(path))) return null;

  const content = await ReactNativeBlobUtil.fs.readFile(path, 'utf8');
  try {
    const record = JSON.parse(content) as AttemptRecord;
    return record.id === id ? record : null;
  } catch (error) {
    // Left truncated by a full disk: clear it so the next app open can recover.
    await ReactNativeBlobUtil.fs.unlink(path);
    throw error;
  }
};

const writeAttempts = async (path: string, record: AttemptRecord) => {
  const content = JSON.stringify(record);
  await ReactNativeBlobUtil.fs.writeFile(path, content, 'utf8');

  if ((await ReactNativeBlobUtil.fs.readFile(path, 'utf8')) !== content) {
    throw new Error('OTA attempt record was not saved correctly');
  }
};

const clearAttempts = async (path: string) => {
  if (await ReactNativeBlobUtil.fs.exists(path)) {
    await ReactNativeBlobUtil.fs.unlink(path);
  }
};

// abs() keeps a device clock that was moved back from blocking updates.
const isWaiting = (record: AttemptRecord, delay: number) =>
  Math.abs(Date.now() - record.at) < delay;

const getRetryDelay = (delays: number[], failures: number) =>
  delays[Math.min(failures, delays.length) - 1] ?? 0;

// Resolves when the promise settles or the time is up, whichever comes first.
const settleWithin = (promise: Promise<unknown>, ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    const finish = () => {
      clearTimeout(timer);
      resolve();
    };
    promise.then(finish, finish);
  });

// Cancels a download that stops receiving data. Android has no read timeout for
// file downloads, so without this a stalled one would keep the loader up forever.
const createStallGuard = (timeout: number) => {
  const CHECKS = 10;
  let idleChecks = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let hasStalled = false;

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };

  // Counts checks rather than elapsed time, so that time spent suspended in the
  // background is not mistaken for a stall.
  const start = (cancel: () => void) => {
    stop();
    if (!(timeout > 0)) return;
    idleChecks = 0;
    timer = setInterval(() => {
      idleChecks += 1;
      if (idleChecks < CHECKS) return;
      stop();
      hasStalled = true;
      cancel();
    }, timeout / CHECKS);
  };

  const downloadManager = {
    fs: ReactNativeBlobUtil.fs,
    config: (options: any) => {
      const configured = ReactNativeBlobUtil.config(options);
      return {
        fetch: (...args: Parameters<typeof configured.fetch>) => {
          const task = configured.fetch(...args);
          start(() => task.cancel());
          // Stop once downloaded: unpacking the bundle reports no progress.
          task.then(stop, stop);
          return task;
        },
      };
    },
  } as unknown as typeof ReactNativeBlobUtil;

  return {
    downloadManager,
    onProgress: () => {
      idleChecks = 0;
    },
    hasStalled: () => hasStalled,
  };
};

const getHeaders = (apiKey: string) => {
  return {
    'Content-Type': 'application/json',
    'Api-Key': apiKey,
  };
};

/** Resolves once the update is installed, has failed, or turned out not to be needed. */
export const checkOTAUpdate = async ({
  key,
  iosPackage,
  androidPackage,
  loaderOptions,
  dialogOptions,
  baseUrl,
  apiKey,
  restartAfterInstall = true,
  restartDelay = 1000,
  onUpdateInstalled,
  retryOptions = {},
  timeoutOptions = {},
  shouldInstall,
}: OTAUpdateProps): Promise<OTAUpdateResult> => {
  const {
    retryInSameSession = false,
    retryDelays = DEFAULT_RETRY_DELAYS,
    maxDownloadAttempts = Infinity,
    maxInstallAttempts = 2,
    reinstallDelay = HOUR,
  } = retryOptions;
  const {
    request: requestTimeout = DEFAULT_REQUEST_TIMEOUT,
    downloadStall = MINUTE,
  } = timeoutOptions;

  try {
    const API_URL = baseUrl;
    const requestConfig = {
      headers: getHeaders(apiKey),
      timeout: requestTimeout,
    };
    const response = await axios.get(
      `${API_URL}projects/get-bundle?key=${key}&iosPackage=${iosPackage}&androidPackage=${androidPackage}`,
      requestConfig
    );

    const currentVersion = await hotUpdate.getCurrentVersion();
    const data =
      Platform.OS === 'android' ? response?.data?.android : response?.data?.ios;
    const version = data?.version ?? 0;
    const forceUpdate = data?.forceUpdate ?? false;
    const url = data?.url ?? '';
    const bundleId = data?.bundleId ?? '';
    const currentAppVersion = DeviceInfo.getVersion();
    const bundleAppVersion = data?.appVersion ?? currentAppVersion;

    const attemptId = getAttemptId(bundleId, version);

    // A bundle that is still active after the delay is healthy. Forgetting its
    // installs keeps a much later rollback from counting against it.
    if (version === currentVersion && !isUpdateInProgress) {
      const install = await readAttempts(getInstallRecordPath(), attemptId);
      if (install && !isWaiting(install, reinstallDelay)) {
        await clearAttempts(getInstallRecordPath());
      }
    }

    if (version <= currentVersion || currentAppVersion !== bundleAppVersion) {
      return { status: 'upToDate' };
    }

    const update: OTAUpdateInfo = {
      bundleId,
      version,
      appVersion: bundleAppVersion,
      forceUpdate,
    };
    const skip = (reason: OTAUpdateSkipReason): OTAUpdateResult => ({
      status: 'skipped',
      update,
      reason,
    });

    // Checked before reading the records, which the running update may be writing.
    if (isUpdateInProgress) {
      return skip('inProgress');
    }

    const previousFailure = sessionFailure;
    if (previousFailure && !retryInSameSession) {
      return skip('waitingToRetry');
    }

    // Getting here with a record means this bundle was installed but is not active.
    const lastInstall = await readAttempts(getInstallRecordPath(), attemptId);
    if (
      lastInstall &&
      (lastInstall.count >= maxInstallAttempts ||
        isWaiting(lastInstall, reinstallDelay))
    ) {
      console.warn(
        `OTA bundle v${version} was installed but did not stay active (installs: ${lastInstall.count}). Continuing with the current bundle.`
      );
      return skip('notStayingActive');
    }

    const failedThisSession = previousFailure?.id === attemptId;
    const lastDownload = failedThisSession
      ? previousFailure
      : await readAttempts(getDownloadRecordPath(), attemptId);
    if (lastDownload) {
      const retryDelay = getRetryDelay(retryDelays, lastDownload.count);

      if (
        lastDownload.count >= maxDownloadAttempts ||
        isWaiting(lastDownload, retryDelay) ||
        // Without a delay, the next try is on the next app open.
        (failedThisSession && !(retryDelay > 0))
      ) {
        console.warn(
          `OTA bundle v${version} could not be downloaded (attempts: ${lastDownload.count}). Continuing with the current bundle until the next retry.`
        );
        return skip('waitingToRetry');
      }
    }

    if (shouldInstall && !(await shouldInstall(update))) {
      return skip('shouldInstall');
    }

    const getDownloadAttempt = (): AttemptRecord => ({
      id: attemptId,
      count: (lastDownload?.count ?? 0) + 1,
      at: Date.now(),
    });
    const saveDownloadAttempt = () =>
      writeAttempts(getDownloadRecordPath(), getDownloadAttempt());

    const handleUpdateFail = (error: any): OTAUpdateResult => {
      sessionFailure = getDownloadAttempt();
      // Unblock the app right away: the report may fail on the same bad network.
      AppLoader.hide();

      axios
        .post(
          `${API_URL}bundles/${bundleId}/count`,
          {
            status: 'failure',
            error: JSON.stringify(
              // An Error loses its message when it is stringified.
              formatError(error instanceof Error ? error.message : error, url)
            ),
            deviceInfo: {
              model: DeviceInfo.getModel(),
              brand: DeviceInfo.getBrand(),
              systemName: DeviceInfo.getSystemName(),
              systemVersion: DeviceInfo.getSystemVersion(),
            },
          },
          requestConfig
        )
        .catch((reportError) => {
          console.warn('Failed to report OTA update failure:', reportError);
        });

      return { status: 'failed', update, error };
    };

    const downloadAndReport = async (): Promise<OTAUpdateResult> => {
      if (version <= (await hotUpdate.getCurrentVersion())) {
        return { status: 'upToDate' };
      }

      AppLoader.show(loaderOptions);

      try {
        // Saved up front so that killing the app mid-download counts as well.
        await saveDownloadAttempt();
      } catch (error) {
        return handleUpdateFail(
          `Could not save OTA download record: ${(error as Error)?.message ?? error}`
        );
      }

      const stallGuard = createStallGuard(downloadStall);

      const handleDownloadFail = async (error: any) => {
        const result = handleUpdateFail(
          stallGuard.hasStalled()
            ? `Download stalled: no data received for ${downloadStall}ms`
            : error
        );
        // The retry delay runs from the failure, not from the start. Awaited so
        // that the next check does not read a half-written record.
        await saveDownloadAttempt().catch((saveError) => {
          console.warn('Failed to update OTA download record:', saveError);
        });
        return result;
      };

      const finishInstall = async (): Promise<OTAUpdateResult> => {
        const updateState = {
          bundleId,
          version,
          appVersion: bundleAppVersion,
          installedAt: new Date().toISOString(),
        };

        try {
          await writeAttempts(getInstallRecordPath(), {
            id: attemptId,
            count: (lastInstall?.count ?? 0) + 1,
            at: Date.now(),
          });
        } catch (error) {
          // Reloading without a record could loop forever, so stay on the
          // running bundle. The new one is picked up on the next app open.
          return handleUpdateFail(
            `Could not save OTA install record: ${(error as Error)?.message ?? error}`
          );
        }

        sessionFailure = null;
        await clearAttempts(getDownloadRecordPath()).catch((error) => {
          console.warn('Failed to clear OTA download record:', error);
        });
        await persistOTAUpdateSuccessState(updateState);

        // Awaited because the app reloads next, which would drop the request.
        await settleWithin(
          axios
            .post(
              `${API_URL}bundles/${bundleId}/count`,
              { status: 'success' },
              requestConfig
            )
            .catch((error) => {
              console.warn('Failed to report OTA update success:', error);
            }),
          requestTimeout > 0 ? requestTimeout : DEFAULT_REQUEST_TIMEOUT
        );

        AppLoader.hide();
        if (restartAfterInstall) {
          setTimeout(reloadAppForOTAUpdate, restartDelay);
        }

        try {
          onUpdateInstalled?.(updateState);
        } catch (error) {
          console.warn('onUpdateInstalled failed:', error);
        }
        return { status: 'installed', update };
      };

      return new Promise<OTAUpdateResult>((resolve) => {
        const handleFail = (error: any) => resolve(handleDownloadFail(error));

        hotUpdate
          .downloadBundleUri(stallGuard.downloadManager, url, version, {
            progress: (received, total) => {
              stallGuard.onProgress();
              if (loaderOptions?.showProgress) {
                const percentage = (
                  (Number(received) / Number(total)) *
                  100
                ).toFixed(1);
                AppLoader.updateProgress(Number(percentage));
              }
            },
            updateSuccess: () => resolve(finishInstall()),
            updateFail: handleFail,
            // The reload is triggered above, once the install is recorded.
            restartAfterInstall: false,
          })
          // Errors thrown before the download starts never reach updateFail.
          .catch(handleFail);
      });
    };

    const startUpdate = async (): Promise<OTAUpdateResult> => {
      // Checked again because another call may have started, or failed, while this
      // one was waiting for the app or for the user to confirm.
      if (isUpdateInProgress) {
        return skip('inProgress');
      }
      if (sessionFailure && sessionFailure !== previousFailure) {
        return skip('waitingToRetry');
      }

      isUpdateInProgress = true;
      let isReloading = false;
      try {
        const result = await downloadAndReport();
        isReloading = result.status === 'installed' && restartAfterInstall;
        return result;
      } finally {
        isUpdateInProgress = isReloading;
      }
    };

    if (forceUpdate) {
      return await startUpdate();
    }

    return await new Promise<OTAUpdateResult>((resolve, reject) => {
      // Only one dialog can be open, so settle the call whose dialog is replaced.
      replaceOpenPrompt?.();
      replaceOpenPrompt = () => resolve(skip('replaced'));

      const isShown = AppAlertDialog.showMessage({
        title: 'Update Available!',
        message: 'A newer version is ready to install.',
        confirmText: 'Update',
        cancelText: 'Cancel',
        onConfirm: () => {
          replaceOpenPrompt = null;
          resolve(startUpdate());
        },
        onCancel: () => {
          replaceOpenPrompt = null;
          resolve({ status: 'cancelled', update });
        },
        ...dialogOptions,
      });

      if (!isShown) {
        replaceOpenPrompt = null;
        reject(new Error('OTAProvider is not mounted'));
      }
    });
  } catch (err) {
    console.warn('OTA update check failed:', err);
    return { status: 'checkFailed', error: err };
  }
};
