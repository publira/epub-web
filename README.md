# EPUB Web

A web application that builds EPUB files from images and extracts the images from EPUB files.

## Features

- **Build**: Generates a fixed-layout EPUB from multiple image files. Select images, ZIP or CBZ archives, or a folder. The browser unpacks archives and uploads only their PNG, JPEG, GIF, and WebP images, in the order of their paths. Preview a uniform page size chosen automatically or set it yourself. You can also keep each page's original size. Choose CBZ as the file format to generate a comic archive of the same page images instead.
- **Extract**: Inspects an existing EPUB for reader compatibility and extracts its images as a ZIP or CBZ file.

The interface is available in English and Japanese. On the first visit it follows the browser's language setting (`Accept-Language`). A language chosen from the on-screen language menu or with `/?lang=ja` or `/?lang=en` is reflected in the URL's `lang` parameter and saved in the `epub-web-locale` cookie for a year, so the server renders later visits in it.

## Running with Docker

Resource limits, timeouts, and other settings are configured with environment variables.

```bash
docker run --rm -p 8080:8080 \
  -e EPUB_WEB_MAX_UPLOAD_SIZE=64 \
  -e EPUB_WEB_MAX_PAGES=100 \
  -e EPUB_WEB_WORKERS=2 \
  ghcr.io/publira/epub-web:latest
```

### Recommended settings by memory size

Recommended environment variable values for the memory available to the host (for example, the memory allocation of a Cloud Run service). Adjust them to prevent running out of memory (OOM) while processing images.

| Setting | 512MiB (default) | 1GiB | 2GiB |
| :-- | :-- | :-- | :-- |
| `EPUB_WEB_MAX_UPLOAD_SIZE` (MB) | `64` | `128` | `256` |
| `EPUB_WEB_MAX_PAGES` | `100` | `200` | `400` |
| `EPUB_WEB_MAX_ASSET_BYTES` (bytes) | `16777216` | `33554432` | `67108864` |
| `EPUB_WEB_WORKERS` | `2` | `4` | `8` |
| `EPUB_WEB_MAX_CONVERSIONS` | `2` | `4` | `8` |

### Environment variables

| Variable | Default | Description |
| --- | --: | --- |
| `HOSTNAME` | `0.0.0.0` | Address to bind to |
| `PORT` | `8080` | Port to listen on |
| `EPUB_WEB_MAX_UPLOAD_SIZE` | `64` | Maximum upload size (MB). `0` means unlimited |
| `EPUB_WEB_MAX_PAGES` | `100` | Maximum number of pages. `0` means unlimited |
| `EPUB_WEB_MAX_ASSET_BYTES` | `16777216` | Maximum size per file (bytes). `0` means unlimited |
| `EPUB_WEB_MAX_IMAGE_LONG_EDGE` | `2048` | Maximum length of an image's long edge (px). `0` means unlimited |
| `EPUB_WEB_MAX_IMAGE_PIXELS` | `4000000` | Maximum number of pixels in an image (W × H). `0` means unlimited |
| `EPUB_WEB_WORKERS` | `2` | Number of parallel image processing workers. `1` or more |
| `EPUB_WEB_MAX_CONVERSIONS` | `2` | Maximum concurrent conversions per Go process, shared by build, extract, inspection, and selected-image archives. `0` means unlimited |
| `EPUB_WEB_MAX_CONVERSION_SCRATCH_BYTES` | `536870912` | Maximum bytes per conversion scratch file. Applies to downloaded inputs, generated image spools, profile archives, and storage output spools. `0` means unlimited |
| `EPUB_WEB_REQUEST_TIMEOUT` | `60s` | Timeout for API requests. `0` means unlimited |
| `EPUB_WEB_SHUTDOWN_TIMEOUT` | `10s` | How long to wait for requests in flight after `SIGTERM` or `SIGINT` before exiting with status `1`. `0` means unlimited |
| `EPUB_WEB_SUPPORTED_LANGUAGES` | `ja,en` | Languages offered and accepted for EPUB metadata (comma-separated BCP 47 tags). The one matching the interface language is the default; otherwise the first one |
| `EPUB_WEB_PUBLIC_URL` | (unset) | Public URL (for example, `https://epub.example.com`). When set, the canonical and `hreflang` `alternate` links are absolute URLs; when unset, they are relative URLs starting with `/` |
| `EPUB_WEB_S3_BUCKET` | (unset) | Private S3-compatible bucket name |
| `EPUB_WEB_S3_ENDPOINT` | AWS S3 endpoint for the region | S3 API endpoint URL. Use HTTPS in production |
| `EPUB_WEB_S3_REGION` | AWS region chain | Bucket region on AWS. Use `auto` on Cloudflare R2 |
| `EPUB_WEB_S3_ACCESS_KEY_ID` | AWS credential chain | Optional S3 access key ID. Set together with the secret access key |
| `EPUB_WEB_S3_SECRET_ACCESS_KEY` | AWS credential chain | Optional S3 secret access key |
| `EPUB_WEB_S3_SESSION_TOKEN` | AWS credential chain | Optional session token when specifying an access key and secret |
| `EPUB_WEB_S3_PATH_STYLE` | `false` | Use `endpoint/bucket/key` addressing. Set to `true` for R2 or a compatible service that requires it |
| `EPUB_WEB_S3_PRESIGN_TTL` | `15m` | Maximum lifetime of a signed URL, as a Go duration in whole seconds (up to `168h`) |
| `EPUB_WEB_S3_RETENTION` | `24h` | Maximum logical project lifetime, as a positive Go duration in whole seconds |
| `EPUB_WEB_GCS_BUCKET` | (unset) | Private Google Cloud Storage bucket name. Selects GCS when set |
| `EPUB_WEB_GCS_SIGNER_EMAIL` | (unset) | Service account email used for IAM Credentials `signBlob`. Required with GCS |
| `EPUB_WEB_GCS_PRESIGN_TTL` | `15m` | Maximum lifetime of a signed URL, as a Go duration in whole seconds (up to `168h`) |
| `EPUB_WEB_GCS_RETENTION` | `24h` | Maximum logical project lifetime, as a positive Go duration in whole seconds |
| `EPUB_WEB_UPLOAD_SESSION_SECRET` | (unset) | Enable direct uploads with a shared secret of at least 32 random bytes, encoded as unpadded Base64url |
| `EPUB_WEB_STORAGE_ENCRYPTION_KEY` | (unset) | Encrypt images uploaded in Build before they reach the bucket. One or more comma-separated master keys of at least 32 random bytes each, encoded as unpadded Base64url. See [Image encryption](#image-encryption) |
| `EPUB_WEB_MAX_UPLOAD_SESSIONS` | `120` | New direct upload sessions the deployment admits per hour. `0` means unlimited |
| `EPUB_WEB_MAX_UPLOAD_SESSIONS_PER_CLIENT` | `10` | New direct upload sessions one client address admits per hour. Applies only with `EPUB_WEB_TRUSTED_PROXIES`. `0` means unlimited |
| `EPUB_WEB_TRUSTED_PROXIES` | (unset) | Comma-separated IP addresses and CIDR prefixes of the reverse proxies whose `X-Forwarded-For` entries name the client. Unset, the client address is unknown and only the deployment-wide session limit applies |

### Conversion memory and scratch space

Each build transforms one input at a time. A decoded 16-bit PNG and its normalized canvas can each need eight bytes per pixel, about 61 MiB together at the default 4,000,000-pixel limit. Rotating a page copies the decoded raster at the same pixel count and releases the original before the canvas is allocated, so at most two rasters are held at a time. Downscaling filters the page row by row and adds only a small working buffer. Rewriting also has a hard ceiling of 16,777,216 pixels per raster, even if the pixel limit is higher or disabled. Budget additional memory for image codecs, archive handling, multipart response buffers, and the Go and Next.js processes. Lower `EPUB_WEB_MAX_CONVERSIONS` before increasing the image size limits on a small instance. Requests take a slot after reading the body. When all slots are taken, the server returns `503 conversion_busy` with `Retry-After`.

On Linux, set `TMPDIR` to a writable disk-backed mount. On Cloud Run the default writable filesystem is in memory, so temporary files there count toward the instance's memory allocation. [Cloud Run filesystem documentation](https://docs.cloud.google.com/run/docs/container-contract#file_system_access)

Size the volume for the following peaks, using `EPUB_WEB_MAX_CONVERSION_SCRATCH_BYTES` as the per-file cap (512 MiB by default).

- A build can have two scratch files open at once. These hold generated images and the profile-validation archive, generated images and the storage output, or the profile archive and the storage output. Budget up to twice the cap plus the input. Multipart input spills to disk within `EPUB_WEB_MAX_UPLOAD_SIZE`. Direct build, extraction, and inspection spool inputs up to the smallest enabled cap among the scratch limit, the upload limit, and the 256 MiB project allowance.
- Direct extraction needs the input spool plus the larger of one ZIP spool or the parallel image spools. It writes up to four image spools at a time, bounded by `EPUB_WEB_WORKERS`. Each image spool is bounded by the scratch cap and the extraction image limits. A selected-image ZIP can use one scratch file for the downloaded selection and one for the generated ZIP.
- Multipart extraction and inspection only spool the request body. Multipart bodies can spill to disk before a conversion slot is taken, so budget for concurrent uploads as well as active conversions.

## Temporary object storage

Set `EPUB_WEB_UPLOAD_SESSION_SECRET` and either `EPUB_WEB_S3_BUCKET` or `EPUB_WEB_GCS_BUCKET` to have Build and Extract upload selected files directly to a private bucket. If both buckets are configured, the app uses GCS. Generate the secret with `openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'` and share it across all replicas. The browser receives a Secure, HttpOnly session cookie on its first page visit. Serve the app and the bucket API over HTTPS in production. For a self-hosted deployment without object storage, leave both bucket settings and the session secret unset. Build and Extract then send files to the app as multipart requests on submission, with scratch files limited to the processing request. The upload session cookie and selection-triggered uploads are disabled.

With temporary storage enabled, the editor saves a versioned draft with page order, metadata, settings, and file references under the same anonymous session. Reopening the editor in the same browser offers to resume the draft or discard its files and results. The editor shows when the draft expires and asks the visitor to reselect files that are missing or were still uploading. Drafts share the upload retention policy. The browser keeps file contents and signed URLs out of local storage.

S3-compatible direct uploads require a provider that verifies SigV4-signed `Content-Length` and `If-None-Match` headers, checks create-only conditions at commit for single PUTs and multipart completion, supports atomic `If-Match` and `If-None-Match` metadata writes, and lists new objects consistently. Run the provider integration test below before enabling a custom endpoint. For providers that lack those guarantees, keep the multipart flow by leaving the session secret unset. [AWS conditional writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html), [R2 conditional operations](https://developers.cloudflare.com/r2/api/s3/conditional-operations/)

Configure a disposable bucket and the runtime credentials for the provider you want to test. Run `pnpm build` and `pnpm test:integration integration/uploads.test.ts`. Run the suite once per provider with its bucket selected. It checks exact-size ingress, create-only uploads, concurrent manifests, ownership, conversion, and revocation of issued URLs. The [Dev Container](CONTRIBUTING.md#dev-container) starts and configures RustFS for local S3 testing. CI uses the same RustFS setup.

### Bucket and credentials

- **AWS S3.** Create a private general-purpose bucket in the application's region and keep S3 Block Public Access enabled. Set the bucket name and use a workload role or another AWS credential chain source. Set the region explicitly if it is absent from the AWS configuration.
- **Cloudflare R2.** Create a private bucket with public access disabled. Use the bucket's S3 endpoint (normally `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`), the `auto` region, and path-style addressing. Create a bucket-scoped object read/write API token and use its S3 access key ID and secret access key on the server. Signed URLs use the S3 API endpoint rather than a public bucket hostname. [R2 presigned URL documentation](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)
- **Google Cloud Storage.** Create a dedicated private bucket with uniform bucket-level access and public access prevention. Enable the Cloud Storage and IAM Service Account Credentials APIs. The app uses Application Default Credentials (ADC) for object operations and IAM Credentials `signBlob`. ADC can come from an attached service account or a Workload Identity Federation configuration. Set `EPUB_WEB_GCS_SIGNER_EMAIL` to the service account named on the signed URLs. Grant the ADC principal `storage.objects.get`, `create`, `delete`, and `list` on the bucket (for example, bucket-scoped Storage Object Admin). Grant the signer object read and create permissions on the bucket. Grant the ADC principal `iam.serviceAccounts.signBlob` on the signer, including when they are the same service account. [Application Default Credentials](https://docs.cloud.google.com/docs/authentication/application-default-credentials), [IAM signing permissions](https://docs.cloud.google.com/storage/docs/authentication/creating-signatures)
- **Other S3-compatible providers.** Set the HTTPS S3 endpoint, signing region, bucket name and credential pair. Enable path-style addressing if the service requires it. The endpoint must be reachable by both browsers and the app. Confirm the compatibility requirements against a disposable bucket before using it for uploads.
- For S3-compatible buckets, grant the server read, write, delete, and abort-multipart access to the temporary object prefixes. Grant bucket listing on the dedicated bucket so the app can enumerate project outputs and distinguish missing objects from access failures. Keep lifecycle configuration permissions with the operator. [AWS HeadObject permissions](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadObject.html#API_HeadObject_RequestSyntax)
- Co-locate compute and storage where practical. Check transfer charges in both directions when using different providers or regions. Conversion reads inputs from the bucket and sends outputs back, and downloads go from the bucket to the browser.

### OIDC federation

The app can reach AWS S3 and Google Cloud Storage without a stored key by exchanging an OIDC token for short-lived credentials. The provider SDKs read the token from a file and renew the credentials. The platform must keep the file current, and the container user (UID 65532 in the published image) must be able to read it.

For AWS S3, create an IAM OIDC identity provider and a role whose trust policy restricts the token's audience and subject, then set the following variables next to the bucket settings. Amazon EKS sets both for a service account associated with an IAM role.

```sh
AWS_ROLE_ARN=arn:aws:iam::123456789012:role/epub-web
AWS_WEB_IDENTITY_TOKEN_FILE=/var/run/secrets/oidc/token
```

Leave `EPUB_WEB_S3_ACCESS_KEY_ID`, `EPUB_WEB_S3_SECRET_ACCESS_KEY`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_PROFILE` unset, since they take precedence over the token file. [AWS assume role provider](https://docs.aws.amazon.com/sdkref/latest/guide/feature-assume-role-credentials.html)

An S3 signed URL stops working when the credentials that signed it expire, even if `EPUB_WEB_S3_PRESIGN_TTL` is longer. These variables request a one-hour session, whatever maximum the role allows. The SDK starts renewing the credentials 15 minutes before they expire, which matches the default TTL, so do not raise the TTL above `15m`. [S3 presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)

For Google Cloud Storage, create a workload identity pool and an OIDC provider, then generate a credential configuration file. It names the token file and contains no secret.

```sh
gcloud iam workload-identity-pools create-cred-config \
  projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL_ID/providers/PROVIDER_ID \
  --credential-source-file=/var/run/secrets/oidc/token \
  --output-file=gcp-credentials.json
```

Mount the file in the container and set `GOOGLE_APPLICATION_CREDENTIALS` to its path. The federated identity is then the ADC principal that needs the bucket and `signBlob` permissions listed above, and `EPUB_WEB_GCS_SIGNER_EMAIL` is still required. [Workload Identity Federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-other-providers)

The app does not read OIDC tokens from request headers. On a platform that provides them only that way, use another credential source.

### Lifecycle and expiry

Configure bucket lifecycle rules before issuing signed URLs. Use the common prefix `epub-web/tmp/` or apply equivalent rules to all three prefixes.

| Prefix | Contents |
| --- | --- |
| `epub-web/tmp/inputs/` | Uploaded source files |
| `epub-web/tmp/outputs/` | Generated EPUBs, CBZs, and ZIPs, and extracted images |
| `epub-web/tmp/manifests/` | Upload sessions, project metadata, and admission counters |

Set object expiration to **one day** by default. For S3-compatible buckets, also abort incomplete multipart uploads after **one day**. Keep these settings aligned with the deployment's retention policy. Use a dedicated bucket with versioning disabled from creation, no Object Lock, and no replication or backups of temporary data. Delete any older versions when migrating a previously versioned deployment. For GCS, disable soft delete and keep the bucket free of retention policies and object holds that prevent overwrites or deletions. Versioning, soft delete, replication and backups can preserve file contents after a discard. Rules must be present in the bucket itself so they continue to work across application restarts. [GCS lifecycle rules](https://docs.cloud.google.com/storage/docs/lifecycle), [GCS soft delete](https://docs.cloud.google.com/storage/docs/disable-soft-delete), [AWS lifecycle rules](https://docs.aws.amazon.com/AmazonS3/latest/userguide/intro-lifecycle-rules.html), [R2 lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)

A session and its projects expire after the selected provider's retention setting (`EPUB_WEB_S3_RETENTION` or `EPUB_WEB_GCS_RETENTION`) or 24 hours, whichever comes first. Signed URLs expire by that deadline and are also subject to the provider's signing credential lifetime. Expiry blocks access. The provider removes the underlying data asynchronously, according to the bucket's lifecycle rules.

Discarding a project revokes app access before attempting cleanup. Successful cleanup deletes published outputs and replaces input keys and possibly in-flight outputs with empty objects. That prevents outstanding create-only writes from restoring user data. Issued GET links lose access to the file contents once cleanup succeeds. A download already in progress may finish. Write attempts may leave incomplete multipart parts, and empty objects, quota records and failed deletions remain eligible for lifecycle cleanup. Keep object expiration at or after the longest session so the empty objects outlive issued PUT URLs. Users can retry a failed cleanup while their session is valid. During rolling upgrades, drain older app instances before enabling discard on the new version so earlier conversions cannot publish untracked outputs after cleanup.

Direct uploads apply the configured request size limit to the total size of the selected inputs, along with the asset and page limits. They also enforce 256 MiB and 256 files per project, 1 GiB and 512 total file reservations per session, and at most eight PUT grants per file. Each session has 24 project slots. Discarding a project frees its slot after cleanup succeeds or the last possible upload grant and conversion lease expire. File and byte reservations remain charged after deletion. Generated EPUBs use the configured scratch cap per file and share the 1 GiB per-session output allowance.

The deployment admits up to `EPUB_WEB_MAX_UPLOAD_SESSIONS` new sessions per hour, 120 by default, and tracks up to 240 management or conversion requests per minute and 2,400 per session. Draft saves consume only the shared per-minute allowance. Discard requests have a separate allowance of 60 per minute and 2,400 per session. Above 1,024 sessions per hour, the hourly allowance is split by session across counters of up to 1,024 sessions each, so a busy hour can turn away a few sessions before the whole allowance is spent.

The hourly session allowance bounds the storage that anonymous sessions can reserve, so once it is spent, visitors without a session cannot upload until the next hour. Anyone can open sessions, so one client can spend the allowance for everyone. Set `EPUB_WEB_TRUSTED_PROXIES` to the addresses of your reverse proxies to also limit each client address to `EPUB_WEB_MAX_UPLOAD_SESSIONS_PER_CLIENT` new sessions per hour; IPv6 clients are counted per /64. The app reads the client address from `X-Forwarded-For`, skipping trusted proxies from the right, and keys its counters with the session secret rather than storing addresses. Next.js sets `X-Forwarded-For` only when the request lacks one, so the app cannot tell whether a request came through a trusted proxy: set this only when every request reaches the app through a proxy that appends the address it received the request from to `X-Forwarded-For`. Size the per-client limit for visitors behind a shared address, such as an office or carrier NAT. Per-client limits do not stop clients with many addresses, so also apply per-client rate limits to `/api/v1/uploads` and its subpaths and to the conversion and inspection endpoints at the public ingress, to shed traffic before it reaches the app or bucket.

### Image encryption

Set `EPUB_WEB_STORAGE_ENCRYPTION_KEY` to have the browser encrypt every image uploaded in Build before its PUT. The bucket then holds ciphertext, so an exposed bucket, leaked storage credentials, or a leaked signed URL do not reveal those images on their own. This adds to HTTPS and to the provider's encryption at rest. It is not end-to-end encryption: the application server holds the key and decrypts each image to build the EPUB.

Encryption covers the images uploaded in Build. EPUBs uploaded in Extract, extracted images, generated EPUBs, CBZs, and ZIPs, and the manifests, which contain filenames, sizes, and draft settings, are stored as before. Multipart builds, which use no object storage, are unaffected.

- **Key.** Generate a key with `openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'`, use a different value from `EPUB_WEB_UPLOAD_SESSION_SECRET`, and share it across all replicas from a secret store that the bucket's credentials cannot read. Each project gets its own key, derived with HKDF-SHA-256 from the master key, the session, and the project. The browser that owns the project receives that key over HTTPS and keeps it in memory. Neither key is written to the bucket, signed URLs, logs, or saved drafts.
- **Format.** Images use AES-256-GCM with a random 96-bit nonce, and are bound to their project and asset. The server authenticates a whole image before decoding any of it, which needs one buffer of up to `EPUB_WEB_MAX_ASSET_BYTES` for each concurrent conversion. The envelope adds 33 bytes to each object. The limits on image and request size apply to the images themselves, and the project and session storage allowances include the envelopes.
- **Enabling it.** First deploy a version that supports encryption to every replica, then set the key on all of them. Projects keep the format they started with until they expire, so drafts from before the change still work, and images added to them remain unencrypted. While the key is rolling out, a replica without it starts unencrypted projects and refuses encrypted ones. Before removing the key or rolling back to an older version, wait until the retention period has passed. Older versions refuse encrypted projects.
- **Rotation.** The first key encrypts new projects, and the others only open the projects they already protect. Append the new key on every replica, then move it to the front, and remove the former key once the retention period has passed.
- **Missing or malformed keys.** Without the key of a project, uploads, previews, and builds for it fail with `503 upload_key_unavailable`, and the visitor can retry or discard the files. A malformed setting makes new Build uploads fail in the same way. The app never falls back to storing images unencrypted. Images whose key is lost cannot be recovered.
- **Deletion.** Discarding a project closes access to its key and clears its files as described above. It does not destroy the key, which can be derived again for as long as the master key exists, so copies kept by versioning or backups remain decryptable with the master key.

### Browser CORS

Allow the application's exact origin on the private bucket, with `PUT` and `GET` and any headers returned with the signed request. For example, an S3-style CORS rule for a single origin uses the following settings.

```json
[
  {
    "AllowedOrigins": ["https://epub.example.com"],
    "AllowedMethods": ["PUT", "GET"],
    "AllowedHeaders": ["Content-Type", "Cache-Control", "If-None-Match"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 300
  }
]
```

For GCS, apply a CORS file with `gcloud storage buckets update gs://BUCKET --cors-file=cors.json`. Signed URLs use the XML API, whose preflight checks the request headers against this rule. [GCS CORS configuration](https://docs.cloud.google.com/storage/docs/cors-configurations)

```json
[
  {
    "origin": ["https://epub.example.com"],
    "method": ["PUT", "GET"],
    "responseHeader": [
      "Content-Type",
      "Cache-Control",
      "x-goog-content-length-range",
      "x-goog-if-generation-match"
    ],
    "maxAgeSeconds": 300
  }
]
```

Treat each signed URL as a bearer credential and keep it out of logs. Use a file or Blob as the PUT body so the browser supplies its byte length. [R2 CORS documentation](https://developers.cloudflare.com/r2/buckets/cors/)

### Before enabling direct uploads

1. Read back the provider's CORS and lifecycle configuration, including multipart abort for S3-compatible buckets, and check that the prefix, retention, and allowed origins match the deployment. Use a disposable bucket to confirm expired objects and any unfinished multipart uploads are eventually removed.
2. Run the provider integration suite and verify that storage blocks anonymous reads, rejects stale writes after discard, and removes access through previously issued download links. Confirm that the ingress and session quotas reject excess requests. Configure provider spending and request alerts for the expected traffic.
3. Keep request bodies, cookies, authorization headers, presigned URL queries, and redirect `Location` headers out of access logs, tracing and error reporting on the app, ingress and storage sides. Configure provider logs to omit signed queries and file metadata. Update the privacy notice for the actual provider, processing locations and retention policy of the deployment.

## API endpoints

### Health checks

- **`GET /livez`**: Returns `200 OK` while the application is running.
- **`GET /readyz`**: Returns `200 OK` when requests can be accepted, and `503 Service Unavailable` while shutting down or otherwise unable to accept them.

### EPUB building and image extraction

These endpoints accept multipart uploads or JSON references to confirmed temporary objects. Errors are returned as JSON (`{"code": "...", "message": "..."}`).

#### `POST /api/build` (build an EPUB or CBZ)

- `images`: **[required]** Image files
- `output_format`: `epub` (default) or `cbz`. See [CBZ output](#cbz-output). Any other value returns `invalid_output_format`.
- `title`: Book title, up to 4 KiB of UTF-8. The download is named after it.
- `direction`: Page progression direction (`rtl` / `ltr`)
- `layout`: `pre-paginated` (default) or `reflowable`
- `spread`: Spread placement (`left` / `right` / `center`)
- `language`: BCP 47 language tag (for example, `ja`). It must be one of `EPUB_WEB_SUPPORTED_LANGUAGES` or a more specific form of one, so `en` also allows `en-US`. Any other value returns `invalid_language`. Omit it to use the first supported language.
- `cover`: `true` makes the first image the cover by default. Set `cover_index` to the zero-based index of a different image in the submitted order. The cover stays in its submitted spine position.
- `authors`: Creator names, in order. Repeat the multipart field or send an array in JSON. Limited to 16 names and 4 KiB of UTF-8 per name. A title, author, or `metadata` value outside its limits or containing a control character that XML does not allow returns `invalid_metadata`.
- `metadata`: Optional publication details. Send a JSON object as a single multipart field or a nested JSON object with direct uploads. Supported keys are `identifier`, `titleFileAs`, `creators` (ordered objects with `name` and optional `fileAs`, replacing `authors` when supplied), `publishers`, `descriptions`, `subjects`, `rights`, `contributors` (ordered arrays of strings), `publicationDate`, `renditionSpread`, and `renditionOrientation`. Optional metadata is limited to 16 KiB of encoded JSON, 16 entries per array, and 4 KiB of UTF-8 per string. Omit `identifier` to generate a new UUID for the publication.
- `split_policy`: `auto` (default) splits landscape body images. `keep` keeps body images intact by default.
- `image_options`: Optional array of objects in the same order as `images` for multipart or `assets` for direct uploads. Send it as one JSON-encoded form field or as a JSON array, respectively. Include one object per input and use `{}` to inherit the book settings.
  - `split`: `auto` inherits the book policy, `split` makes two pages, and `keep` keeps one page. Explicit splitting requires an image at least two pixels wide.
  - `placement`: `auto` centers the opening body page if it is intact. With a left or right book placement, subsequent automatic pages alternate sides using the previous body page's actual side, including after a split. After a centered body page, they start from the book's chosen side. If an automatic page would repeat the side of the first half of the next split, it is centered so the split halves can share a spread. Use `center` to show an intact page on its own, or `left` or `right` to assign its side explicitly. Covers are always intact and centered. Split halves keep their respective sides and follow reading direction. For odd widths, the right half gets the extra column.
  - `rotation`: Optional clockwise rotation in degrees (`0`, `90`, `180`, or `270`). Rotation is applied to the encoded raster before deciding whether to split or selecting a viewport.
  - `background`: Optional opaque `#RRGGBB` color for padding and transparent pixels. The settings apply to both halves of a split image.
- `blank_pages`: Optional array of logical blank pages. Send it as JSON in one multipart form field or as an array in a direct build. Each object has a zero-based `before_image` index into the submitted images or assets. Use the number of inputs to append a page. List entries in ascending order, with entries at the same index kept in the submitted order. Optional `placement` and `background` use the same values as image options. Blank pages default to white. The cover index still counts only image inputs.
- `chapters`: Optional array of entries in depth-first order. Send a single JSON-encoded multipart field or an array in the direct upload body. Each entry has a nonblank `title`, a zero-based `imageIndex` in the submitted `images` or `assets` order, and an optional `depth` (0 for a top-level chapter, up to 7). An entry without an `imageIndex` is a heading and must have children. Linked entries follow spine order and can share a title or target. The array supports 256 entries, 1 KiB of UTF-8 per title, and 16 KiB of title text in total. Invalid entries return `invalid_chapters`. Omitting the array or sending an empty array generates page-number navigation.
- `viewport`: `auto` (default), `manual`, or `original` for fixed-layout output
- `viewport_width` and `viewport_height`: Both required for `manual`. Each is a decimal integer from 1 to 2,147,483,647 pixels.
- `normalize_raster`: Set to `true` to resize the page images themselves. Requires fixed layout with `auto` or `manual` sizing. Defaults to `false`. For direct uploads, send a JSON boolean.
- `profile`: Optional publication profile for either Build transport. Send `ebpaj`, `kadokawa`, or `kindle`. Omit it or send `none` to skip profile checks.
- `image_preset` accepts `original` (default), `high` (2,560 px, JPEG quality 92), `standard` (1,920 px, quality 82), `lightweight` (1,280 px, quality 65), or `custom`. The server caps preset dimensions to its configured long-edge and pixel limits.
- `image_max_long_edge` and `image_jpeg_quality` are required for `custom`. Send both as decimal strings. The long edge must be at least 1 px and within the server's limits. JPEG quality ranges from 1 to 100.
- `image_format` defaults to `auto`. Optimized presets recompress JPEG sources and retain other source formats when their rasters can be copied. Transformed non-JPEG sources use lossless PNG with transparency, and transformed GIFs use their first frame. Choose `png` to produce lossless PNG pages or `jpeg` to encode all pages as lossy JPEGs on white. The `original` preset uses `auto` and keeps unchanged assets byte for byte.

Open **Build presets** to save reusable conversion settings in the current browser. Enter a name and choose **Save as new preset**. Select a saved preset and choose **Apply preset** to replace the current conversion settings. To rename a preset or replace its saved settings, select it, edit the name or conversion settings, and choose **Update preset from current settings**. Presets include the file format, layout, binding direction, spread placement, split policy, fixed-layout page sizing, image quality, and publication profile. Book metadata, per-page edits, and source files stay with the book. Presets are available with either upload transport and are independent of temporary drafts.

The Build list shows the pages in rows. Drag a page by its handle to reorder it, or focus the handle and use the keyboard. A mouse can also drag the thumbnail. To reach a page of a long book, choose it above the list and select **Go to page**. The summary next to the generate button counts the images, the blank pages, the images split in two, and the output pages they become.

Select **Page settings** on a page in the Build list to rotate, split, or place it, to change its background, to replace its image, and to insert a blank page after it. A page with settings of its own is marked **Custom settings** in the list. **Previous page** and **Next page** move through the list without closing the dialog. Each setting shows whether it follows the book settings or is set for that page, and **Reset** returns it to the inherited value. The list, the cover control, and the chapter controls name both the position of an image among the images and the EPUB pages it becomes, because split images and blank pages shift the pages that follow. **Show in page list** next to the cover and chapter controls moves to the image they refer to.

Open **Chapters and table of contents** in Build to add named chapter starts. Titles can contain text in any language, including multiple languages in one title. Choose the start image and use the nesting controls to organize the table of contents. Chapters follow the images when you reorder them. A chapter on a split image opens the left half in LTR and the right half in RTL. Removing an image removes its chapter markers, and moving a chapter beyond its parent section promotes it in the preview. Blank titles are skipped, and repeated labels are allowed. Resuming a saved temporary draft restores the markers whose images are still available.

Automatic sizing uses the most frequent exact width and height among body pages after applying the split policy and per-image overrides. An intact landscape image contributes its full dimensions and fits inside the selected canvas, with space above and below when the canvas is narrower in proportion. Ties go to the first page of the tied size in reading order. Blank pages are excluded from the size calculation. The cover supplies the dimensions when there are no body images. Automatic and manual sizing center each image in the common viewport and preserve its aspect ratio. The server splits spreads before applying the resolution and format settings to each page raster. The page limit counts the cover, both halves of every split spread, and every blank page.

The optional **Resize page images for reader compatibility** control fits each page image inside a raster canvas. When an optimized preset caps that canvas, the logical viewport keeps its chosen dimensions. The server fits and encodes each page directly from the original raster or its split half. PNG canvases preserve transparency in optimized presets. In `original`, a changed raster uses a white PNG canvas. An unsplit image that already fits the original canvas keeps its bytes. Rewriting operates on the encoded raster and drops orientation metadata.

The cover stays whole. An optimized build shares its output image between the spine page and the cover thumbnail. Original mode retains the original cover for thumbnails when raster normalization rewrites the spine image. The original uploads remain available for regeneration while the Build selection and any temporary upload session are active. The Build form reports the generated EPUB's byte size.

The **Publication profile** selector checks the generated EPUB. EBPAJ and KADOKAWA check asset folders, image names and formats, image sizes and pixel counts, progressive JPEG, and XHTML sizes. Kindle checks image and XHTML sizes and progressive JPEG. The checks cover the installed library’s rules. Run EPUBCheck, reader compatibility testing, and any additional distributor checks separately.

Selecting a profile keeps the selected page order, image settings, and metadata. **Use Standard JPEG settings** explicitly selects the Standard preset and baseline JPEG output, which you can review and edit before building. Profile findings are advisory, and successful builds still return the EPUB. For direct uploads, edit the settings and regenerate with the same confirmed inputs.

Both Build transports return `X-EPUB-Build-Profile` on success when a profile was requested. The header is JSON with `profile` and a `findings` array. Each finding has a `code`, `severity` (`error` or `warning`), `count`, and, when applicable, an example archive `path`. An empty array means the checks found no issues. `imageUnchecked` identifies checks skipped by the 8 MiB per-image and 128 MiB total scan budgets.

The configured pixel and long-edge limits apply to input rasters and normalized canvases. The asset byte limit applies to inputs and generated images. See [conversion memory and scratch space](#conversion-memory-and-scratch-space) for resource limits.

Each blank uses the common canvas in automatic and manual modes. With original sizing or a reflowable layout, blanks use the most frequent body image page size after rotation and splitting, or the cover size if there are no body images. A blank is encoded as a solid image and survives image extraction. Each explicit background override fits its image to the common canvas and bakes in the selected color for viewport-only and raster-normalized output. In original sizing it fills transparency at the page's own raster size. The image quality settings still cap the output raster size.

Clients can send `viewport=original` to keep per-page sizing. For reflowable output, the API ignores the three viewport fields. Requesting raster normalization with original sizing or reflowable output returns `invalid_raster_mode`.

##### CBZ output

A CBZ holds the page images that the EPUB would show, in the same order, and nothing else. The cover stays in its submitted position, and split policy, page edits, blank pages, reading direction (for the order of split halves), and image quality apply as they do to an EPUB. Images that no setting changes keep their original bytes.

- Pages are named by number and image type, such as `001.jpg` and `002.png`. Numbers have at least three digits and as many as the last page needs. Input file names are not used. The same pages produce the same archive.
- The images are stored without compression, and the response has the `application/vnd.comicbook+zip` content type.
- `layout` is ignored. The viewport fields only apply with `normalize_raster`, which resizes the images to that page size.
- `authors`, `metadata`, `chapters`, `language`, `spread`, and page placement are validated but not stored. The Build form hides them and keeps their values for a later EPUB.
- Publication profiles check EPUB files, so a `profile` other than `none` returns `invalid_profile`.

##### Fixed-layout verification

EPUBCheck 5.4.0 passed with zero errors or warnings for automatic RTL and LTR books with a differently sized cover, body pages of mixed sizes, and an odd-width spread. Manual sizing, original sizing, and a cover-only book also passed.

EPUBCheck 5.4.0 also passed with zero errors or warnings for raster normalization with automatic RTL and LTR sizing, manual sizing, and a cover-only book. In Thorium Reader 3.5.1 on Linux, the viewport-only and raster-normalized RTL editions displayed the landscape cover and translucent square centered, the matching portrait filling its page, and the split spread in the same reading order. The raster edition embedded opaque white padding. Apple Books, Kobo, and readers that derive layout from embedded raster sizes were not tested.

#### `POST /api/extract` (extract images)

- `epub`: **[required]** EPUB file to extract images from
- `include_metadata`: Set to `1` to get a ZIP containing `epub-web.json` and numbered image entries at `images/0`, `images/1`, and so on. The manifest contains `metadata`, `readingDirection`, `spreadStartIndex`, and `images` in spine order, plus optional `chapters`. Each image entry contains `path`, `mimeType`, and any applicable `cover`, `placement`, and `viewport` fields. The response includes `X-EPUB-Extract-Metadata: zip-v1`. Without this option, the archive contains the image paths and provides the legacy bounded headers.

Build offers the extracted publication details and compatible page settings after you add selected images. Choose whether to apply them or keep the current draft settings, then edit any fields before generating. A new publication identifier is the default. The source cover can be retained when its image is selected, and imported pages keep explicit placements and intact images. A shared fixed-layout viewport is reused when all selected pages have the same dimensions. The browser's image downloads contain the images only.

Applying the source settings keeps supported chapter titles, including nesting, for the selected images. A chapter targeting a page with several images is attached to the first extracted image from that page. Rebuilt links open at the start of the page. Chapter entries use the same format as Build, with `imageIndex` referring to the extraction result's `images` array. Image-based rebuilding discards original text, stylesheets, annotations, and unsupported navigation. Extraction omits unsupported metadata and values that exceed its limits. The `metadata.omitted` flag signals omitted oversized values. If `EPUB_WEB_SUPPORTED_LANGUAGES` does not cover the source language, choose another language before building.

#### `POST /api/v1/inspect` (inspect an EPUB)

Choose **Inspect EPUB** in Extract to see the package version, metadata, reading direction, cover, spine and image counts, image formats and dimensions, and fixed-layout viewport sizes before extracting images. The report uses the EPUB library's structure checks, selected Kindle profile checks, and reader compatibility heuristics. It analyzes local archive contents and image headers. It skips external resources and does not run EPUBCheck.

Send a multipart `epub` file or JSON `{project, assets: [id]}` referring to exactly one confirmed EPUB in the current Extract session. The same reference can be used for extraction after inspection. Requests that reach inspection return a private, non-cacheable JSON report, including for unreadable EPUBs. Findings contain a stable `code`, a `severity` of `error`, `warning`, or `info`, and an optional location or spine entry number. The report limits each list to 128 details and indicates when checks cannot be completed or details have been omitted.

### Direct uploads

Upload management and conversion requests use same-origin JSON authenticated by the anonymous session cookie. Use a fresh UUID for each project and file.

- `POST /api/v1/uploads` accepts `{project, mode, files: [{id, name, size}]}`, with `mode` set to `build` or `extract`, and returns up to 16 grants at a time. PUT each file to its grant's URL with the returned headers. The browser supplies the signed byte length. When a grant includes `encryption: 1`, send the envelope described below in place of the file. `size` is always the size of the file.
- `POST /api/v1/uploads/key` accepts `{project}` and returns `{version, key}` for an encrypted Build project of the same session, with the 32-byte project key in Base64. A version 1 envelope is the ASCII bytes `EPWE`, the byte `1`, a random 12-byte nonce, and the AES-256-GCM ciphertext followed by its 16-byte tag. The associated data is the first five bytes of the envelope followed by the 16 bytes of the project UUID and those of the asset UUID. Use a new nonce for every PUT.
- `POST /api/v1/uploads/confirm` accepts `{project, assets: [id]}` and returns the subset verified in storage.
- `POST /api/v1/uploads/renew` accepts the same references and returns a fresh grant for each pending file. A confirmed file's entry omits the URL.
- `POST /api/v1/uploads/draft` reads the current draft status with `{}` or resumes it with `{resume: {scope, revision}}`. `PUT` saves `{scope, revision, document}`. `DELETE` accepts `{scope, revision}`, revokes the saved draft and its projects, and retries any outstanding cleanup. Stale writes receive `409 draft_conflict`. Draft saves accept gzip-compressed JSON. The editor uses keepalive to send a final snapshot on page exit and can supersede its own still-pending save. If that snapshot is too large for a keepalive request, the most recent regular save remains the recoverable draft.
- `POST /api/v1/uploads/discard` revokes those references and attempts cleanup. An empty `assets` list discards the project and its outputs. A `204` confirms cleanup. On a temporary error, retry the same request.
- Send `{project, assets: [id]}` to `/api/build`, `/api/extract`, or `/api/v1/inspect` once the inputs are confirmed. For builds, list assets in page order and include EPUB metadata such as `title`, `authors`, `direction`, `layout`, `spread`, `language`, `cover`, the viewport fields, and the image quality fields in the same JSON body. Supply manual viewport dimensions as decimal strings. Extraction and inspection take exactly one asset.
- A JSON build request generates the file synchronously and returns `{project, asset, filename, size, url}` after the file has been saved in private storage. The `size` field gives the archive length in bytes. Navigate to the short-lived signed URL to download it with its filename and `application/epub+zip` content type, or `application/vnd.comicbook+zip` for a CBZ. The URL grants access to anyone who has it until it expires or the file is discarded. A fresh build can reuse the same confirmed inputs while the project session is valid. Multipart builds return the file in the response.

- A JSON extraction returns `{project, archive, filename, url, title, readingDirection, spreadStartIndex, metadata, chapters?, images: [{id, name, size, mimeType, cover?, placement?, viewport?}]}` after the ZIP and images have been written to private storage. Images are listed in spine order. The signed `url` downloads the ZIP as `application/zip`. Publication details are returned in the private JSON response and stay out of the stored image ZIP.
- `GET /api/v1/uploads/download?project=…&asset=…` redirects to a fresh signed URL for one image or the archive under the same session. Use `kind=input` for a confirmed upload, which is an envelope if its project is encrypted, or `kind=output` for a published conversion result. `POST /api/v1/uploads/download` takes `{project, assets: [id]}` and returns `{filename, url}` for a ZIP of the selected images in request order. Add `format: "cbz"` for a CBZ, which numbers the pages and takes their extensions from the image contents, and `title` to name the archive (`selected-images` by default). The project must still be active to resolve its references. Signed URLs expire at their own deadline. Discard closes access to the stored files before then when cleanup succeeds.
- To reuse extracted images in a JSON build, list their IDs alongside any confirmed uploads in `assets`, and set `sources` to an object mapping each extracted image ID to its Extract project ID. Use a fresh Build project UUID when there are no new uploads. The source projects and the Build project must belong to the same upload session.
- Extraction and inspection also bound archives to 2,048 entries, 512 MiB of uncompressed data, 64 MiB per entry, and 1 MiB per package, container, or XHTML entry. Direct extraction returns at most 256 image references. Configured upload, image, page, and timeout limits still apply.

## Limitations

`next start` serves HTTP/1.1 only, without cleartext HTTP/2 (h2c). Behind a platform that caps the size of HTTP/1.1 requests, such as Cloud Run's 32 MiB, multipart uploads stop at that cap. Direct uploads send file bodies to the bucket.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Released under the [Apache License 2.0](LICENSE).
