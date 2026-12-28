# react-native-3rddigital-appupdate

A React Native library for **seamless Over-The-Air (OTA) updates** with:

- 🔄 Automatic version checks
- 📥 Bundle download & installation (iOS & Android)
- ⚡ Configurable user prompts (dialogs) & loaders
- 🛠️ CLI tool for building & uploading bundles to your update server

## 🚀 Installation

```sh
npm install react-native-3rddigital-appupdate
# or
yarn add react-native-3rddigital-appupdate
```

This package has peer dependencies that also need to be installed:

```sh
npm install react-native-blob-util react-native-device-info react-native-ota-hot-update
```

Run pod install for iOS:

```sh
cd ios && pod install
```

## 📦 Usage in Your App

- Wrap your app with the OTAProvider to enable the loader and dialog components globally:

```sh
import React, { useEffect } from 'react';
import { Alert, Button, View, Text } from 'react-native';
import {
  OTAProvider,
  checkOTAUpdate,
  consumeOTAUpdateSuccessState,
  reloadAppForOTAUpdate,
} from 'react-native-3rddigital-appupdate';

const App = () => {
  const [pendingUpdate, setPendingUpdate] = React.useState(null);

  useEffect(() => {
    const initializeOTAUpdate = async () => {
      const updateState = await consumeOTAUpdateSuccessState();

      if (updateState) {
        Alert.alert(
          'Update successful',
          `OTA bundle v${updateState.version} is now active.`
        );
      }

      await checkOTAUpdate({
        baseUrl: 'https://your-api-url.com',
        apiKey: 'YOUR_API_KEY',
        key: 'YOUR_PROJECT_KEY',
        iosPackage: 'com.example.ios',
        androidPackage: 'com.example.android',
        restartAfterInstall: false,
        restartDelay: 1000,
        onUpdateInstalled: (state) => {
          setPendingUpdate(state);
        },
        loaderOptions: {
          text: 'Downloading update...',
          showProgress: true,
        },
        dialogOptions: {
          title: 'Update Available',
          message: 'A new version is ready to install.',
        },
      });
    };

    void initializeOTAUpdate();
  }, []);

  return (
    <OTAProvider>
      <View>
        <Text>My App Content</Text>
        {pendingUpdate ? (
          <Button
            title={`Reload to apply OTA v${pendingUpdate.version}`}
            onPress={reloadAppForOTAUpdate}
          />
        ) : null}
      </View>
    </OTAProvider>
  );
};

export default App;
```

If you already use a toast library, replace `Alert.alert(...)` with your toast call. The important part is calling `consumeOTAUpdateSuccessState()` once when the app starts so you can show a success message after the OTA-triggered reload.

## ⚙️ API Reference

🔹 checkOTAUpdate(options: OTAUpdateProps)

- Checks the server for available updates and installs if needed.

Options:

| Key                   | Type                                      | Required | Description                                                                                                                    |
| --------------------- | ----------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `baseUrl`             | string                                    | ✅       | Base url for app update                                                                                                        |
| `apiKey`              | string                                    | ✅       | API key sent in the `Api-Key` header for authentication                                                                        |
| `key`                 | string                                    | ✅       | Project key to identify the app on your update server                                                                          |
| `iosPackage`          | string                                    | ✅       | iOS bundle/package identifier                                                                                                  |
| `androidPackage`      | string                                    | ✅       | Android bundle/package identifier                                                                                              |
| `restartAfterInstall` | boolean                                   | ❌       | Whether the app should restart automatically after OTA install. Defaults to `true`                                             |
| `restartDelay`        | number                                    | ❌       | Delay in milliseconds before restart after install. Defaults to `1000`                                                         |
| `onUpdateInstalled`   | `(state: OTAUpdateSuccessState) => void`  | ❌       | Called after the OTA bundle is installed, useful when `restartAfterInstall` is `false` and you want to trigger reload manually |
| `loaderOptions`       | object                                    | ❌       | Customize loader UI (see below)                                                                                                |
| `dialogOptions`       | object                                    | ❌       | Customize alert dialog UI (see below)                                                                                          |
| `shouldInstall`       | `(update) => boolean \| Promise<boolean>` | ❌       | Return `false` to leave an available update alone, for example to skip one version                                             |
| `retryOptions`        | object                                    | ❌       | How often a failing update is tried again (see below)                                                                          |
| `timeoutOptions`      | object                                    | ❌       | Time limits for API requests and downloads (see below)                                                                         |

`checkOTAUpdate` resolves when the update is finished, not when the download starts. It never rejects. Avoid awaiting it before showing your first screen. The result has a `status`:

| Status        | Extra fields       | Meaning                                                                                                                       |
| ------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `upToDate`    |                    | No newer bundle for this app version                                                                                          |
| `skipped`     | `update`, `reason` | Left alone. `reason` is `shouldInstall`, `waitingToRetry`, `notStayingActive`, `inProgress` or `replaced` (by a newer dialog) |
| `cancelled`   | `update`           | The user declined the update                                                                                                  |
| `installed`   | `update`           | Installed. The app reloads next, or on the next app open                                                                      |
| `failed`      | `update`, `error`  | The download or install failed                                                                                                |
| `checkFailed` | `error`            | The check itself failed, for example because the device is offline                                                            |

`update` contains `bundleId`, `version`, `appVersion` and `forceUpdate`. With `restartAfterInstall`, save anything you need in `onUpdateInstalled`, because the reload follows after `restartDelay`.

```tsx
const result = await checkOTAUpdate({
  // ...required options
  shouldInstall: (update) => update.version !== 12,
});

if (result.status === 'failed') {
  console.warn(`Update ${result.update.version} failed`, result.error);
}
```

Retry options (`retryOptions`), all optional:

| Key                   | Type     | Default                       | Description                                                                                                                                                                               |
| --------------------- | -------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `retryInSameSession`  | boolean  | `false`                       | After a failure, updates are skipped until the next app open. With `true`, `checkOTAUpdate` tries again in the same session once the wait is over, and installs a newer bundle right away |
| `retryDelays`         | number[] | `[900000, 3600000, 21600000]` | Milliseconds to wait after the 1st, 2nd, 3rd... failed download (15 min, 1 h, 6 h). The last value repeats. `[]` retries once per app open                                                |
| `maxDownloadAttempts` | number   | no limit                      | Failed downloads (at least 1) after which the bundle is skipped until a new bundle or native build is released                                                                            |
| `maxInstallAttempts`  | number   | `2`                           | Times (at least 1) the same bundle may be installed if it does not stay active, for example because it crashes on launch                                                                  |
| `reinstallDelay`      | number   | `3600000`                     | Milliseconds to wait before installing such a bundle again (1 h)                                                                                                                          |

Timeout options (`timeoutOptions`), all optional:

| Key             | Type   | Default | Description                                                                                   |
| --------------- | ------ | ------- | --------------------------------------------------------------------------------------------- |
| `request`       | number | `15000` | Milliseconds allowed for each API request. `0` disables it                                    |
| `downloadStall` | number | `60000` | Milliseconds a download may go without receiving data before it is cancelled. `0` disables it |

```tsx
await checkOTAUpdate({
  // ...required options
  retryOptions: {
    retryInSameSession: true,
    retryDelays: [5 * 60 * 1000, 30 * 60 * 1000],
    maxDownloadAttempts: 5,
  },
  timeoutOptions: { request: 10000, downloadStall: 30000 },
});
```

Failure handling:

- If a download or install fails, the loader closes and the user continues on the current bundle.
- Failed downloads are remembered after the app is killed. The same bundle is tried again on the first app open after the delay in `retryDelays`. To also retry while the app stays open, set `retryInSameSession` and call `checkOTAUpdate` when `AppState` becomes `active`. Killing the app during a download counts as a failure. A new bundle or native build is tried right away, on the next app open or with `retryInSameSession` in the same session.
- Only one update runs at a time, so calling `checkOTAUpdate` repeatedly (for example on every `AppState` change) does not start parallel downloads.
- If a bundle installs but is not active after the reload (for example because it crashes on launch and is rolled back), the app continues on the current bundle. The same bundle is installed again after `reinstallDelay`, up to `maxInstallAttempts` times in total.
- A download starts only after the attempt has been recorded on disk, and the app reloads only after the install has been recorded. If recording fails (for example because storage is full), the app continues on the current bundle.
- After an install, the success report is sent before `onUpdateInstalled` and the reload, waiting at most the `request` timeout (15 seconds if that is disabled). After a failure, the loader closes without waiting for the report.

🔹 OTAProvider

- Renders background components (AppLoader, AppAlertDialog) that handle UI for downloads and update prompts.
- Must be included once, usually at the root of your app.

🔹 consumeOTAUpdateSuccessState()

- Reads the one-time OTA success marker saved before app reload and clears it immediately after reading.
- Use this during app startup to show a success toast or alert after a bundle installs successfully.

Returns:

| Key           | Type   | Description                               |
| ------------- | ------ | ----------------------------------------- |
| `bundleId`    | string | Bundle identifier returned by your server |
| `version`     | number | Installed OTA bundle version              |
| `appVersion`  | string | Native app version associated with bundle |
| `installedAt` | string | ISO timestamp when install completed      |

🔹 reloadAppForOTAUpdate()

- Manually reloads the app so an installed OTA bundle becomes active.
- Useful together with `restartAfterInstall: false` and `onUpdateInstalled`.

🔹 Loader (AppLoader)

- Global loader shown when downloading an update.

Props (LoaderOptions):

| Key                 | Type      | Default           | Description                                     |
| ------------------- | --------- | ----------------- | ----------------------------------------------- |
| `text`              | string    | `undefined`       | Text displayed below the spinner                |
| `color`             | string    | `#2563EB`         | Spinner color                                   |
| `backgroundColor`   | string    | `rgba(0,0,0,0.3)` | Overlay background color                        |
| `textColor`         | string    | `#fff`            | Loader text color                               |
| `containerStyle`    | ViewStyle | `{}`              | Custom style for the loader container           |
| `textStyle`         | TextStyle | `{}`              | Custom style for the loader text                |
| `progressTextStyle` | TextStyle | `{}`              | Custom style for the loader progress text       |
| `showProgress`      | boolean   | `false`           | Show real-time download percentage (e.g. “45%”) |

🔹 Dialog (AppAlertDialog)

- Global confirmation dialog used to prompt users for updates.

Props (DialogOptions):

| Key                  | Type       | Default             | Description                            |
| -------------------- | ---------- | ------------------- | -------------------------------------- |
| `title`              | string     | `"Alert"`           | Dialog title                           |
| `message`            | string     | `""`                | Dialog message                         |
| `cancelText`         | string     | `"Cancel"`          | Cancel button text                     |
| `confirmText`        | string     | `"OK"`              | Confirm button text                    |
| `onCancel`           | () => void | `undefined`         | Callback when cancel is pressed        |
| `onConfirm`          | () => void | `undefined`         | Callback when confirm is pressed       |
| `titleStyle`         | TextStyle  | `{}`                | Style override for title text          |
| `messageStyle`       | TextStyle  | `{}`                | Style override for message text        |
| `cancelButtonStyle`  | ViewStyle  | `{}`                | Style override for cancel button       |
| `confirmButtonStyle` | ViewStyle  | `{}`                | Style override for confirm button      |
| `cancelTextStyle`    | TextStyle  | `{}`                | Style override for cancel button text  |
| `confirmTextStyle`   | TextStyle  | `{}`                | Style override for confirm button text |
| `overlayColor`       | string     | `'rgba(0,0,0,0.3)'` | Overlay background color               |

## 🖥️ CLI Tool – appupdate

- This package also provides a CLI for building and uploading OTA bundles.

### Environment Variables

The CLI reads the following environment variables from your `.env` file:

| Variable                          | Description                                                |
| --------------------------------- | ---------------------------------------------------------- |
| `APPUPDATE_BASE_URL`              | Base URL of your update server                             |
| `APPUPDATE_API_KEY`               | API key used for authentication (pre-filled in the prompt) |
| `APPUPDATE_AWS_REGION`            | AWS region for S3 uploads                                  |
| `APPUPDATE_AWS_ACCESS_KEY_ID`     | AWS access key ID for S3 uploads                           |
| `APPUPDATE_AWS_SECRET_ACCESS_KEY` | AWS secret access key for S3 uploads                       |
| `APPUPDATE_AWS_BUCKET_NAME`       | AWS S3 bucket name for bundle storage                      |

### Build & Upload

```sh
npx appupdate android
npx appupdate ios
npx appupdate all
```

You will be prompted for:

- API Token
- Project ID
- Environment (development / production)
- Version
- Force Update (true/false)

What it does

- Bundles your React Native JS + assets
- Zips the output
- Uploads bundle + metadata to your update server

## 📄 License

- This project is licensed under the [MIT License](./LICENSE).
