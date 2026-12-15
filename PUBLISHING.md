# Store Publishing Guide

## Prerequisites

1. **Build the packages** with the **Release** workflow (see
   [Automation](#automation); with its default inputs it only builds), or
   locally:
   ```bash
   yarn prepare:store
   ```
   This cleans `.output` and creates the ZIP packages for every browser.

2. **Verify Packages**
   - Chrome: `.output/ci-browser-extension-*-chrome.zip`
   - Edge: `.output/ci-browser-extension-*-edge.zip` (built, but not attached to releases while Edge is on hold)
   - Firefox: `.output/ci-browser-extension-*-firefox.zip`
   - Firefox Sources: `.output/ci-browser-extension-*-sources.zip`
   - Firefox review sources: `*-amo-sources.zip`, made by the workflows: the
     sources completed so that review can build them (see
     [Firefox AMO](#firefox-amo))
   - Safari (desktop): `.output/ci-browser-extension-*-safari.zip`
   - Safari (iOS/mobile): `.output/ci-browser-extension-*-safari-mobile.zip`

## Chrome Web Store

### Initial Submission

1. **Developer Account**
   - Create a [Chrome Web Store Developer Account](https://chrome.google.com/webstore/devconsole/)
   - Pay one-time $5 registration fee

2. **Upload Extension**
   - Click "New Item"
   - Upload `ci-browser-extension-*-chrome.zip`
   - Fill out store listing details

3. **Store Listing Requirements**
   - **Name**: Companion Intelligence
   - **Summary**: Brief description (132 characters max)
   - **Description**: Detailed description with features
   - **Category**: Choose appropriate category
   - **Icons**: 128x128px icon (included in package)
   - **Screenshots**: At least 1 screenshot (1280x800 or 640x400)
   - **Promotional images**: Optional but recommended

4. **Privacy & Permissions**
   - Review and justify all requested permissions
   - Provide privacy policy if collecting user data
   - Single purpose compliance statement

### Updates

1. Confirm the dashboard item ID matches the existing public listing. A
   similarly named rejected draft with a different ID is a different item and
   will not update existing users.
2. Upload the new ZIP file with its incremented manifest version.
3. Use the concise description and version notes in
   [`store-assets/STORE-LISTING.md`](store-assets/STORE-LISTING.md); keep data-use
   disclosures aligned with the package and privacy policy.
4. Submit for review.

## Firefox Add-ons (AMO)

### Initial Submission

1. **Developer Account**
   - Create a [Firefox Add-ons Developer Account](https://addons.mozilla.org/developers/)
   - No registration fee

2. **Upload Add-on**
   - Go to "Submit a New Add-on"
   - Upload `ci-browser-extension-*-firefox.zip`
   - Upload the review sources, `*-amo-sources.zip` (source code required)

3. **Add-on Details**
   - **Name**: Companion Intelligence
   - **Summary**: Brief description
   - **Description**: Detailed description
   - **Categories**: Select appropriate categories
   - **Tags**: Relevant keywords
   - **Icons**: Included in package

4. **Source Code Review**
   - Firefox requires source code for review
   - Include build instructions in sources
   - Explain any minified/compiled code

### Updates

1. Upload the new package and its review sources
2. Increment version number
3. Add version notes
4. Submit for review

## Apple App Store (Safari)

Unlike Chrome and Firefox, **Safari extensions have no upload API.** A Safari
Web Extension runs wrapped inside a native macOS/iOS app, and that app is what
App Store Connect publishes. This repo builds the web-extension bundle
(`yarn build:safari` / `yarn zip:safari`); turning it into a signed app happens
outside this repo. Companion Memory for iOS builds the iOS extension from a
pinned commit of this repository, so a release here reaches that app only when
its pin moves.

App Store Connect can also package the extension itself, without a Mac: after
creating an app record (which needs a bundle identifier), open **Users and
Access → Xcode Cloud → Safari Web Extension Packager** and upload the desktop
zip (`*-safari.zip`, with `manifest.json` at its root). Packaging time counts
against the Apple Developer Program's Xcode Cloud hours. See Apple's
[packaging guide](https://developer.apple.com/documentation/safariservices/packaging-and-distributing-safari-web-extensions-with-app-store-connect).
The steps below build the wrapper with Xcode instead.

### Prerequisites

- **Apple Developer Program** membership ($99/yr) with access to App Store
  Connect for the Lifescope Inc. team.
- **Xcode** installed (Safari's `safari-web-extension-converter` ships with
  the Xcode command line tools: `xcrun --find safari-web-extension-converter`
  should resolve once Xcode is installed).
- A decided **bundle identifier** for the wrapper app (e.g.
  `com.companionintel.extension` — confirm the real one with whoever owns App
  Store Connect access before generating the project, since it's effectively
  permanent once submitted).

### 1. Build the web-extension bundle

```bash
yarn build:safari          # desktop → .output/safari-mv2
yarn build:safari-mobile   # iOS     → .output/safari-mv3
```

(`yarn zip:safari` / `yarn zip:safari-mobile` produce the same output already
zipped — the converter in the next step wants the unzipped folder, so use the
`build:*` output directly, or unzip first if you started from a release asset.)

### 2. Generate the Xcode wrapper

```bash
xcrun safari-web-extension-converter \
  --no-prompt \
  --bundle-identifier com.companionintel.extension \
  --copy-resources \
  --force \
  .output/safari-mv2
```

This scaffolds a new Xcode project (a container app + a Safari Web Extension
target) alongside the web-extension source it copied in. It is **not**
committed to this repo — regenerate it per release, or keep a separate
companion project once the team decides to maintain one long-term.

### 3. Configure signing and metadata in Xcode

- Open the generated `.xcodeproj`, select your Apple Developer **Team** under
  Signing & Capabilities for both the container app and extension targets.
- Set the app version / build number to match `package.json`'s `version`.
- Verify the app icon (`store-assets/safari/app-icon-1024.png`, 1024×1024, no
  alpha) and the extension's `Info.plist` permissions look right.

### 4. Archive, validate, and upload

- **Product → Archive** in Xcode, then use the Organizer to **Distribute App**
  (App Store Connect → Upload), or drive it from the command line with
  `xcodebuild -exportArchive` and an export options plist whose destination is
  `upload`. App Store uploads need Xcode 26 (the 26 SDKs) or later; Apple has
  announced that from April 2027 they need the 27 SDKs.

### 5. App Store Connect listing

Use the **Apple App Store** section of
[`store-assets/STORE-LISTING.md`](store-assets/STORE-LISTING.md) for listing
copy, the privacy manifest (`PrivacyInfo.xcprivacy`) fields, and the App Store
privacy questionnaire answers. Screenshots: `store-assets/shared/screenshot-1..4.png`.

### Updates

1. Repeat steps 1–4 with the bumped `package.json` version.
2. Increment the Xcode project's build number (App Store Connect rejects a
   re-used build number even if the marketing version is unchanged).
3. Add "What's New" text (mirror the CHANGELOG entry).
4. Submit for review.

## Store Requirements Checklist

### Chrome Web Store
- [ ] Extension follows [Chrome Extension Quality Guidelines](https://developer.chrome.com/docs/webstore/quality_guidelines/)
- [ ] All permissions are justified and minimal
- [ ] Privacy policy provided (if applicable)
- [ ] Screenshots and promotional images ready
- [ ] Single purpose compliance verified

### Firefox Add-ons
- [ ] Extension follows [Firefox Add-on Policies](https://extensionworkshop.com/documentation/publish/add-on-policies/)
- [ ] Source code and build instructions included
- [ ] All code is explained and documented
- [ ] No obfuscated or minified code without justification

### Apple App Store (Safari)
- [ ] Apple Developer Program membership active for the Lifescope Inc. team
- [ ] Bundle identifier confirmed with whoever owns App Store Connect access
- [ ] Extension follows [Safari Web Extension guidelines](https://developer.apple.com/documentation/safariservices/safari_web_extensions)
- [ ] `PrivacyInfo.xcprivacy` fields filled in (see STORE-LISTING.md)
- [ ] App icon (1024×1024, no alpha) and screenshots ready
- [ ] Signing team selected and build number incremented in Xcode

## Review Process

### Chrome Web Store
- **Timeline**: 1-7 days for new submissions, 24-48 hours for updates
- **Review Focus**: Functionality, privacy, single purpose
- **Common Issues**: Excessive permissions, unclear purpose, policy violations

### Firefox Add-ons
- **Timeline**: 1-10 days depending on complexity
- **Review Focus**: Code quality, security, user experience
- **Common Issues**: Unclear source code, unnecessary permissions, UX problems

### Apple App Store (Safari)
- **Timeline**: Typically 1-3 days, but first-time app submissions and any App
  Review escalation can take longer
- **Review Focus**: App Review guidelines (not just the extension review),
  privacy manifest accuracy, permission justification
- **Common Issues**: Missing/incorrect `PrivacyInfo.xcprivacy`, container app
  feeling like a bare wrapper with no standalone value, signing/provisioning
  mistakes

## Post-Publishing

### Monitor Performance
- Check extension analytics in developer dashboards
- Monitor user reviews and ratings
- Track installation/usage metrics

### User Support
- Respond to user reviews
- Provide support documentation
- Handle bug reports and feature requests

### Updates and Maintenance
- Regular security updates
- Browser API compatibility updates
- Feature improvements based on user feedback

## Automation

The repository includes manually dispatched GitHub Actions workflows:

- **CI/CD** (`build-and-test.yml`): lint, type-check and tests (including the
  release scripts'), then builds Chrome, Firefox and Safari (desktop and
  iOS).
- **Release** (`release.yml`): packages every browser from a tag, or from the
  selected branch when `release_tag` is empty. With the default inputs it
  publishes nothing; each side effect is its own choice:

| Input | Default | Effect |
|---|---|---|
| `release_tag` | empty | Tag to package; `package.json` must name its version. Empty: a dry run from the selected branch |
| `github_release` | off | Create the tag's GitHub release with the Chrome, Firefox, sources and Safari packages and their checksums. Files already on a release are never replaced |
| `chrome_web_store` | `none` | `upload` sends the package as a draft; `publish` also submits it for review |
| `chrome_publish_type` | `default` | When submitting: `default` publishes on approval, `staged` holds the approved version until it is published in the dashboard |
| `firefox_add_ons` | `none` | `upload` uploads and validates the package; `publish` submits it as a listed version with its review sources |

Every run keeps the packages as a workflow artifact for 14 days (2 days when
the run sends to Firefox, because the artifact then also holds the review
sources). They are unsigned: the stores sign what they accept. A run also
completes the [Firefox review sources](#firefox-amo) and fails unless
rebuilding from them gives an identical Firefox package. Only tag builds
compile in error reporting.
A store that was chosen but lacks any of its secrets receives nothing: the plan
warns, and the store's job stops as it starts, after the GitHub release, if one
was chosen, has been created. The job reads its secrets when it starts, so
adding the missing ones and using **Re-run failed jobs** reaches the store. The
run summary says what happened to each target; only an accepted submission reads
as submitted. Store review happens after the run, so check the public listing
before calling a version live. Microsoft Edge is built, but neither released nor
published.

For example, tag `v1.6.4`, then run **Release** with `release_tag=v1.6.4` to
build and check it, and run it again with `github_release`,
`chrome_web_store` and `firefox_add_ons` set to release it. To retry only a
store after the release exists, use **Re-run failed jobs**, which reuses the
same packages while the run's artifact is kept, or run it again with
`github_release` off: a new build's files differ from the released ones, and the
release is never overwritten.

CI produces the raw Safari web-extension bundles; it does not run
`safari-web-extension-converter` or Xcode. Wrapping, signing and App Store
submission happen outside this repo (see
[Apple App Store (Safari)](#apple-app-store-safari)).

## CI/CD Auto-Publish Setup

**A store's first submission has to happen manually** (as described earlier in
this doc); the APIs only update an existing listing. The workflows read the
value of each store secret only in the step that talks to that store; the plan
and the store job's first step learn only whether each one is set.

Add secrets with `gh secret set NAME --repo companionintelligence/CI-Browser-Extension`
(it prompts for the value — nothing gets typed on the command line or pasted
into chat/logs) or via the repo's Settings → Secrets and variables → Actions
in the GitHub UI. Whoever holds each store's developer account should be the
one generating and adding these, since they require access to the
manually-submitted listing. Then run **Verify Store Credentials**, which signs
in to each configured store and reads the listing without changing it. A
release run sends to a store only when its input chooses that store, and that
store's job stops, sending nothing, if the store lacks a secret when the job
starts. No `STORE_PUBLISH_OPTIONAL` repository variable is needed.

### Firefox AMO

| Secret | Where to get it |
|---|---|
| `AMO_JWT_ISSUER` | addons.mozilla.org/developers → Manage API Keys → generates an issuer (JWT `iss`) + secret pair |
| `AMO_JWT_SECRET` | Same page, shown once at generation time |

The workflow uploads the package through the add-on submission API, waits for
validation, and for `publish` creates a listed version with the review sources.
The account must be an author of the listing.

Mozilla reviewers rebuild the package from its sources. The review sources
(`*-amo-sources.zip`) are WXT's source zip plus the archives of the
`@companionintelligence` packages, which need a GitHub account to download,
under `.yarn/cache`; a `.yarnrc.yml` that reads them; `SOURCE-BUILD.md`; and,
for a build with error reporting, the public address compiled into it. Every
run builds them, to prove that the package rebuilds from them, but they join
the run's artifact only when that run sends to Firefox Add-ons (`upload` or
`publish`), and then for 2 days. Anyone signed in to GitHub can download the
artifact of a run in this public repository, so the archive carries only the
packages listed in `.github/scripts/review-archive-packages.json`, which have
been checked to be public (`gh api orgs/companionintelligence/packages/npm/<name>
--jq .visibility`). A run stops if `yarn.lock` resolves any other package from
GitHub Packages: check that package, then add it to the list. The GitHub release
carries the plain source zip.

To submit a release that already exists, run **Publish Existing Firefox
Release** with its tag. It downloads the release's Firefox package and sources,
completes and rebuilds the sources and, by default, stops there (`check`, which
leaves the completed archive out of the run's artifact); `upload` and `publish`
send them to Firefox Add-ons without rebuilding the package or changing the
release.

### Chrome Web Store

| Secret | Where to get it |
|---|---|
| `CHROME_EXTENSION_ID` | The ID shown on the item's Chrome Web Store Developer Dashboard page (also in its URL) |
| `CHROME_PUBLISHER_ID` | The publisher ID shown in the Developer Dashboard's publisher settings |
| `CHROME_CLIENT_ID` / `CHROME_CLIENT_SECRET` | Google Cloud Console → OAuth client, with the Chrome Web Store API enabled on the project |
| `CHROME_REFRESH_TOKEN` | Obtained once through the OAuth 2.0 flow for that client with the `https://www.googleapis.com/auth/chromewebstore` scope. While the consent screen is in "Testing", refresh tokens expire after seven days |

The workflow uses the [Chrome Web Store API
V2](https://developer.chrome.com/docs/webstore/using-api): it uploads the
package, waits until the store has read it and, for `publish`, submits it for
review. The publisher account needs 2-step verification. The listing's data
disclosures are answered in the dashboard.

### Microsoft Edge Add-ons (on hold)

Edge publishing is on hold: its job in `release.yml` and its steps in
`verify-store-credentials.yml` are commented out, so no run reads these
secrets, releases the Edge zip, or submits to Edge. The setup below is kept for
when Edge is approved and they are restored.

| Secret | Where to get it |
|---|---|
| `EDGE_PRODUCT_ID` | The product GUID on the extension's Partner Center listing page or in its URL |
| `EDGE_CLIENT_ID`, `EDGE_API_KEY` | Partner Center → Microsoft Edge → **Publish API** → enable the new experience (v1.1) → **Create API credentials** |

When re-enabled, the release workflow uses Microsoft's v1.1 Add-ons Update API, which sends the
API key in `Authorization: ApiKey` and the client ID in `X-ClientID`. Microsoft
ended support for the older v1 bearer-token flow in 2024. API keys can expire;
keep the current key in GitHub Secrets and rotate it there when Partner Center
shows it expiring. The first Edge product/listing must be created and submitted
manually in Partner Center before the update API can publish later versions.

The credential check makes a read-only request for a deliberately nonexistent
operation. A 404 is expected when the API accepts the credentials and the
product is reachable, but the check cannot distinguish a bad product ID from a
missing operation; confirm the product GUID in Partner Center. The release
workflow then uploads the package, waits for upload validation, submits it for
certification, and waits for the submission operation to finish. A successful
workflow means the submission was accepted for review, not that Microsoft has
approved or made it public.

See Microsoft's current [Edge Add-ons Update API documentation](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api)
and [REST API reference](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/addons-api-reference).
