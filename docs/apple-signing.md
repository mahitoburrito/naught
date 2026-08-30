# Apple Developer signing and notarization

OpenUI's direct-download macOS release must be signed with a **Developer ID Application** certificate and notarized by Apple. The bundle identifier is `com.openui.desktop`.

## One-time account setup

1. Enroll the Apple Account in the paid Apple Developer Program.
2. In Xcode, add the enrolled account under **Settings > Accounts** and create a **Developer ID Application** certificate.
3. Create an app-specific password at `account.apple.com`.
4. Store notarization credentials in the macOS Keychain. Do not commit credentials:

   ```bash
   xcrun notarytool store-credentials openui-notary \
     --apple-id "$APPLE_ID" \
     --team-id "$APPLE_TEAM_ID" \
     --password "$APPLE_APP_SPECIFIC_PASSWORD"
   ```

## Build a signed and notarized release

With the Developer ID certificate installed in the login Keychain:

```bash
CSC_NAME="Developer ID Application: <account name> (<team id>)" \
APPLE_KEYCHAIN_PROFILE="openui-notary" \
npm run dist:mac -- --arm64
```

Electron Builder signs `OpenUI.app` with the hardened runtime and the entitlements in `build/`, submits it to Apple's notary service, staples the ticket, and then creates the DMG and ZIP.

## Verify before distribution

```bash
npm run verify:mac -- release/mac-arm64/OpenUI.app
```

The verification fails unless the bundle has a non-ad-hoc Developer ID signature, a Team ID, hardened runtime, Gatekeeper acceptance, and a stapled notarization ticket.

## CI follow-up

After the first local release succeeds, export the Developer ID certificate as a password-protected PKCS#12 file and add it plus App Store Connect API-key notarization credentials as encrypted GitHub Actions secrets. Never commit a certificate, private key, app-specific password, API key, or Team ID credential profile.
