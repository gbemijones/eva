# Opening Eva the first time

You build Eva on your own Mac. Apple has not checked ("notarized") this build, because notarizing needs a paid Apple Developer account.

Usually macOS opens it without any warning: Gatekeeper checks apps downloaded from the internet, and this one was built on your Mac. If the app was copied from somewhere else (a download, AirDrop, a USB drive), macOS may warn that it cannot check Eva for malicious software.

## If macOS warns

1. Try to open Eva once and close the warning.
2. Open **System Settings > Privacy & Security**, scroll to the message about Eva, and click **Open Anyway**.
3. Confirm.

On macOS 13 and 14, right-clicking Eva in Applications and choosing **Open** also works. macOS remembers the choice for that build.

## Signing: why it matters

`./scripts/setup.sh` creates a certificate called "Eva Code Signing" in your login keychain. It is self-signed and stays on your Mac. `npm run package` signs Eva with it. Because the signature stays the same from build to build:

- macOS keeps the permissions you granted (microphone, Accessibility, Screen Recording);
- Eva can keep reading her encrypted keys without asking.

The first time codesign uses the certificate, macOS may ask to allow it. Choose **Always Allow**.

If setup could not make a working certificate, build with `npm run package:adhoc`. That signs "ad hoc", which macOS treats as a new app after every rebuild. You will then grant permissions again, and macOS may ask again for access to "eva Safe Storage" in the Keychain, after each rebuild.
