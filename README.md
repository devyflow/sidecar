# Sidecar

Sidecar is a Windows dock for sending text, links, and files between your phone and laptop using Telegram Saved Messages. The laptop connects directly to Telegram through TDLib. You use your regular Telegram app on your phone.

## Download

Get the portable Windows x64 `.exe` from [GitHub Releases](https://github.com/devyflow/sidecar/releases). The build is unsigned and Windows may show an unknown-publisher warning. Verify the download against the SHA-256 checksum included with the release.

## Set up the dock

1. Open Sidecar. In the public build, enter your own API ID and hash from [Telegram's API development tools](https://my.telegram.org/apps). A build configured by a publisher can open the QR sign-in directly.
2. On your phone, open **Telegram → Settings → Devices → Link Desktop Device** and scan the code.
3. Enter your Telegram two-step verification password in Sidecar if prompted. Your Saved Messages will then open in the dock.

## Use it

- On your phone, share or forward something to **Saved Messages**. It appears in the dock when Telegram syncs it.
- In Sidecar, write a note, paste a link, or attach or drop files to send to the same chat. Files can be up to 2 GB each. Use **Ctrl+Enter** to send a note.
- Use **Copy**, **Open link**, or **Save** on an item. For native file drag and drop, click **Prepare drag**, then drag its **Drag out** button into another app.
- Use **Ctrl+Shift+Space** or the tray icon to open the dock. **Esc** or the window’s hide button keeps it running in the tray. Use the tray menu to quit.
- Use **Telegram account → Disconnect Telegram** to sign this dock out. You can also revoke the session from **Devices** in the Telegram app.

Windows encrypts the locally stored app credentials and the key used to encrypt the TDLib session database. Files downloaded for saving or dragging may remain in the user's local Telegram cache. Saved Messages uses Telegram cloud storage.

## Dock controls

The two indicators show your Telegram session and internet reachability independently. Internet reachability uses a small HTTPS connectivity check once per minute. The dock opens on **Recent**, with messages from every category shown newest first. Click a photo thumbnail to enlarge it. Choose **Links & text**, **Photos**, **PDFs**, or **Files** to filter Saved Messages. You can hide Recent or turn off inline previews in **Dock settings → Behavior**.

Open the gear for 13 themes (including White), a custom accent, a dock width down to 208 px, and Windows sign-in startup. Drag the window edges to resize it. Sidecar stays visible on uncovered desktop space, and an overlapping app covers it. Win+D shows the desktop and dock together. Use the tray or global shortcut to show or hide the dock. To change the shortcut, open **Dock settings → Behavior**, select **Record keys** or type a combination, then select **Save shortcut**. The footer shows the active shortcut.

Choose a photo folder in the display or in settings. Each slide follows the photo’s proportions and leaves the playback controls below the picture. Photos advance in filename order. Use the display controls to pause or step through them, and settings to change the photo size and interval. The slideshow pauses while the dock is hidden.

**Auto-copy** puts new Saved Messages text, links, and photos on your clipboard while the dock runs. Switch it off in settings. **Notes** enables a separate local scratchpad. The microphone records up to ten minutes, with playback, discard, and send controls before transfer to your phone.

**Settings → Clear history** clears the selected time range from the feed on this laptop. Telegram originals, saved files, and the photo folder stay intact. Select the separate local notes checkbox to delete notes from that range.

## Run or package from source

On Windows x64 with Node.js 22.12 or newer:

```powershell
npm ci
npm run setup-runtime
npm start
```

`npm run preview` opens an offline sample inbox. `npm run check` checks JavaScript syntax. `npm run setup-runtime` also builds the desktop pin helper from `DesktopPin.cs` using the Windows .NET Framework compiler.

### Configure a release

Register Sidecar once under **API development tools** on Telegram's developer portal. Select **Desktop** as the platform. [Telegram application registration](https://core.telegram.org/api/obtaining_api_id)

Run `npm run dist` to build the portable executable into `release/`. Public builds omit the publisher's app identity. For a private configured build, set `SIDECAR_TELEGRAM_API_ID` and `SIDECAR_TELEGRAM_API_HASH` in the build environment, or create the ignored file `telegram-app.local.json` with `apiId` (number) and `apiHash` (string). That build embeds the supplied values; do not distribute it if those values are private. Telegram sign-in and its encrypted session database stay on each recipient's laptop.
