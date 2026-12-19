# Permissions

macOS asks before Eva can use the microphone or control apps. You can change these at any time in **System Settings > Privacy & Security**.

| Permission | Who asks | Needed for | Without it |
| --- | --- | --- | --- |
| Microphone | Eva | Hearing "Eva" and your requests | You can still type in the panel |
| Accessibility | Eva Helper | Clicking and typing in other apps for you | Eva cannot control apps |
| Screen Recording | Eva Helper | Seeing the screen while she controls an app | Eva cannot control apps |

**Eva Helper** is a small companion app inside Eva. It alone holds the Accessibility and Screen Recording permissions, and it only accepts Eva's fixed commands.

## Check what is granted

Eva > Settings > **Connections** shows the microphone, Accessibility and Screen Recording state. `./scripts/doctor.sh` cannot read these from Terminal, so it sends you there.

## Grant or fix

1. Open **System Settings > Privacy & Security**.
2. Open **Microphone**, **Accessibility** or **Screen Recording**.
3. Turn on **Eva** (microphone) or **Eva Helper** (the other two). If it is listed but not working, remove it with the minus button and open Eva again.
4. If a change does not take effect, quit Eva and open it again.

After a rebuild with `npm run package:adhoc`, macOS treats Eva as a new app, so grant these again. Builds signed with the local certificate keep them (see [gatekeeper.md](gatekeeper.md)).
