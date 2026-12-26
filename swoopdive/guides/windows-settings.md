---
id: windows-settings
name: Windows Settings
mac:
win: SystemSettings.exe
sites:
about: settings of Windows
checked: Windows 11, 2026-12-25
sources: https://learn.microsoft.com/en-us/windows/apps/develop/launch/launch-settings, https://support.microsoft.com/en-us/windows/keyboard-shortcuts-in-windows-dcc61a57-8ff0-cffe-9796-cb9706c75eec
---
- Open: Start > Settings (win+i). Click a group on the left, then a row on the right.
- Quickest inside: click the search box at the top left, type one word (mouse, printer, default), click the match.
- Straight to a page: win+r, type a page name, enter. `ms-settings:display`, `ms-settings:sound`, `ms-settings:bluetooth`, `ms-settings:printers`, `ms-settings:network-wifi`, `ms-settings:defaultapps`, `ms-settings:appsfeatures`, `ms-settings:startupapps`, `ms-settings:windowsupdate`. More under the topic pages.
- The page name is the same in every language, so it also works when the menus are not in English.
- Rows with an arrow open a further page; rows with a small down arrow unfold. The path at the top of the page leads back.
- win+u opens Accessibility, ctrl+win+v the sound output list.
- Careful: switches act at once, there is no save button.
- Careful: some changes open a question of User Account Control on a dark screen. Only the user can answer it.
- Careful: privacy, sign-in, firewall and update settings are security settings. Change them only when the user asked for exactly that.
- Careful: old settings open in a separate Control Panel window; look for it behind Settings.

## pages
- After win+r type `ms-settings:` and one of these, without a space.
- Screen: display, nightlight, personalization, personalization-background, colors, themes, taskbar, lockscreen
- Sound and devices: sound, sound-devices, apps-volume, bluetooth, printers, mousetouchpad, typing, camera
- Network: network-status, network-wifi, network-ethernet, network-vpn, network-proxy, network-airplanemode
- Programs: appsfeatures, defaultapps, startupapps
- System: about, notifications, quiethours, powersleep, storagesense, clipboard, troubleshoot, recovery
- Time and language: dateandtime, regionlanguage, regionformatting, keyboard
- Privacy: privacy, privacy-microphone, privacy-webcam, privacy-location
- Update: windowsupdate, windowsupdate-history
- Some pages exist only when the device has the part (camera, touchpad, Wi-Fi).
