# EPUB Web

A web application that builds EPUB files from images and extracts the images from EPUB files.

## Features

- **Build**: Generates a fixed-layout EPUB from multiple image files. Preview a uniform page size chosen automatically or set it yourself. You can also keep each page's original size.
- **Extract**: Extracts the images from an existing EPUB file and downloads them as a ZIP file.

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
| `EPUB_WEB_REQUEST_TIMEOUT` | `60s` | Timeout for API requests. `0` means unlimited |
| `EPUB_WEB_SHUTDOWN_TIMEOUT` | `10s` | How long to wait for requests in flight after `SIGTERM` or `SIGINT` before exiting with status `1`. `0` means unlimited |
| `EPUB_WEB_SUPPORTED_LANGUAGES` | `ja,en` | Languages offered for EPUB metadata (comma-separated). The one matching the interface language is the default; otherwise the first one |
| `EPUB_WEB_PUBLIC_URL` | (unset) | Public URL (for example, `https://epub.example.com`). When set, the canonical and `hreflang` `alternate` links are absolute URLs; when unset, they are relative URLs starting with `/` |
| `EPUB_WEB_S3_BUCKET` | (unset) | Private bucket name. Leave all `EPUB_WEB_S3_*` variables unset to disable storage |
| `EPUB_WEB_S3_ENDPOINT` | AWS S3 endpoint for the region | S3 API endpoint URL. Use HTTPS in production |
| `EPUB_WEB_S3_REGION` | AWS region chain | Bucket region on AWS. Use `auto` on Cloudflare R2 |
| `EPUB_WEB_S3_ACCESS_KEY_ID` | AWS credential chain | Optional S3 access key ID. Set together with the secret access key |
| `EPUB_WEB_S3_SECRET_ACCESS_KEY` | AWS credential chain | Optional S3 secret access key |
| `EPUB_WEB_S3_SESSION_TOKEN` | AWS credential chain | Optional session token when specifying an access key and secret |
| `EPUB_WEB_S3_PATH_STYLE` | `false` | Use `endpoint/bucket/key` addressing. Set to `true` for R2 or a compatible service that requires it |
| `EPUB_WEB_S3_PRESIGN_TTL` | `15m` | Maximum lifetime of a signed URL, as a Go duration in whole seconds (up to `168h`) |
| `EPUB_WEB_S3_RETENTION` | `24h` | Maximum logical project lifetime, as a positive Go duration in whole seconds |
| `EPUB_WEB_UPLOAD_SESSION_SECRET` | (unset) | Enable direct uploads with a shared secret of at least 32 random bytes, encoded as unpadded Base64url |

## Temporary object storage

Set `EPUB_WEB_S3_BUCKET` and `EPUB_WEB_UPLOAD_SESSION_SECRET` to have Build and Extract upload selected files directly to a private bucket. Generate the secret with `openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'` and share it across all replicas. The browser receives a Secure, HttpOnly session cookie on its first page visit. Serve the app and the bucket API over HTTPS in production. Deployments without a session secret continue to use multipart uploads.

Direct uploads require a provider that verifies SigV4-signed `Content-Length` and `If-None-Match` headers, enforces create-only object writes, and implements atomic `If-Match` and `If-None-Match` writes for metadata. Run the provider integration test below before enabling a custom endpoint. For providers that lack those guarantees, keep the multipart flow by leaving the session secret unset. [AWS conditional writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html)

With a disposable bucket configured through the `EPUB_WEB_S3_*` variables, run `pnpm build` and `pnpm test:integration integration/uploads.test.ts`. The test checks exact-size ingress, create-only uploads, concurrent manifests, ownership, and both conversion endpoints against the bucket. The [Dev Container](CONTRIBUTING.md#dev-container) starts and configures RustFS for local development. CI uses the same setup.

### Bucket and credentials

- **AWS S3.** Create a private general-purpose bucket in the application's region and keep S3 Block Public Access enabled. Set the bucket name and use a workload role or another AWS credential chain source. Set the region explicitly if it is absent from the AWS configuration.
- **Cloudflare R2.** Create a private bucket with public access disabled. Use the bucket's S3 endpoint (normally `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`), the `auto` region, and path-style addressing. Create a bucket-scoped object read/write API token and use its S3 access key ID and secret access key on the server. Signed URLs use the S3 API endpoint rather than a public bucket hostname. [R2 presigned URL documentation](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)
- Grant the server read, write, delete, and abort-multipart access to the temporary object prefixes. If the application needs to distinguish missing objects from permission failures on AWS, grant `s3:ListBucket` on the dedicated bucket so AWS can return `404` on missing objects. Keep lifecycle configuration permissions with the operator. [AWS HeadObject permissions](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadObject.html#API_HeadObject_RequestSyntax)

### Lifecycle and expiry

Configure bucket lifecycle rules before issuing signed URLs. Use the common prefix `epub-web/tmp/` or apply equivalent rules to all three prefixes.

| Prefix | Contents |
| --- | --- |
| `epub-web/tmp/inputs/` | Uploaded source files |
| `epub-web/tmp/outputs/` | Finished EPUB and ZIP files |
| `epub-web/tmp/manifests/` | Upload sessions, project metadata, and admission counters |

Set object expiration to **one day** by default and abort incomplete multipart uploads after **one day**. Keep these settings aligned with the deployment's retention policy. Use a dedicated bucket without versioning, or configure expiration for noncurrent versions and removal of expired delete markers as well. Rules must be present in the bucket itself so they continue to work across application restarts. [AWS lifecycle rules](https://docs.aws.amazon.com/AmazonS3/latest/userguide/intro-lifecycle-rules.html), [R2 lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)

A session and its projects expire after `EPUB_WEB_S3_RETENTION` or 24 hours, whichever comes first. Signed PUT URLs expire by that deadline or sooner if the signing credentials expire. Removing a file or resetting a project revokes the app's references immediately. The object and its byte reservation stay in place so an outstanding create-only PUT cannot replace it. The bucket lifecycle deletes the data later. Set its expiration at or after the longest session so it does not remove objects while their signed PUT URLs are still usable.

Direct uploads apply the configured request size limit to the total size of the selected inputs, along with the asset and page limits. They also enforce 256 MiB and 256 files per project, 1 GiB and 512 total file reservations across 24 projects per session, and at most eight PUT grants per file. Generated EPUBs have a separate limit of 512 MiB per file and 1 GiB per session. The bucket admits up to 120 new sessions per hour and tracks up to 240 management or conversion requests per minute and 2,400 per session. Apply per-client rate limits to `/api/v1/uploads` and its subpaths at the public ingress to shed traffic before it reaches the app or bucket.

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

Return the signed URL and required headers to the browser while keeping the secret access key on the server. Treat the URL as a bearer credential and keep it out of logs. Use a file or Blob as the PUT body so the browser supplies its byte length. [R2 CORS documentation](https://developers.cloudflare.com/r2/buckets/cors/)

## API endpoints

### Health checks

- **`GET /livez`**: Returns `200 OK` while the application is running.
- **`GET /readyz`**: Returns `200 OK` when requests can be accepted, and `503 Service Unavailable` while shutting down or otherwise unable to accept them.

### EPUB building and image extraction

These endpoints accept multipart uploads or JSON references to confirmed temporary objects. Errors are returned as JSON (`{"code": "...", "message": "..."}`).

#### `POST /api/build` (build an EPUB)

- `images`: **[required]** Image files
- `title`: EPUB title
- `direction`: Page progression direction (`rtl` / `ltr`)
- `layout`: `pre-paginated` (default) or `reflowable`
- `spread`: Spread placement (`left` / `right` / `center`)
- `language`: Language code (for example, `ja`)
- `cover`: `true` makes the first image the cover
- `viewport`: `auto` (default), `manual`, or `original` for fixed-layout output
- `viewport_width` and `viewport_height`: Both required for `manual`. Each is a decimal integer from 1 to 2,147,483,647 pixels.

Automatic sizing uses the most frequent exact width and height among body pages after landscape spreads are split. Ties go to the first page of the tied size in reading order. An explicitly designated cover stays whole and supplies the dimensions when it is the only page. Automatic and manual sizing center each image in the common viewport and preserve its aspect ratio and uploaded bytes. Landscape splitting still encodes the two halves, and the browser's existing resizing for the configured image limit happens before upload. The page limit counts the cover and both halves of every split spread.

Clients that rely on the former per-page sizing can send `viewport=original`. For reflowable output, the API ignores all three viewport fields and retains the existing image layout.

##### Fixed-layout verification

EPUBCheck 5.4.0 passed with zero errors or warnings for automatic RTL and LTR books with a differently sized cover, body pages of mixed sizes, and an odd-width spread. Manual sizing, original sizing, and a cover-only book also passed. Thorium Reader 3.5.1 on Linux displayed the automatic RTL book with centered padding on the landscape cover and a square outlier and full-page rendering for the matching portrait body. Apple Books and Kobo were unavailable for testing.

#### `POST /api/extract` (extract images)

- `epub`: **[required]** EPUB file to extract images from

### Direct uploads

Upload management and conversion requests use same-origin JSON POSTs authenticated by the anonymous session cookie. Use a fresh UUID for each project and file.

- `POST /api/v1/uploads` accepts `{project, mode, files: [{id, name, size}]}`, with `mode` set to `build` or `extract`, and returns up to 16 grants at a time. PUT each file to its grant's URL with the returned headers. The browser supplies the signed byte length.
- `POST /api/v1/uploads/confirm` accepts `{project, assets: [id]}` and returns the subset verified in storage.
- `POST /api/v1/uploads/renew` accepts the same references and returns a fresh grant for each pending file. A confirmed file's entry omits the URL.
- `POST /api/v1/uploads/discard` revokes those references. An empty `assets` list discards the project.
- Send `{project, assets: [id]}` to `/api/build` or `/api/extract` once the inputs are confirmed. For builds, list assets in page order and include EPUB metadata such as `title`, `authors`, `direction`, `layout`, `spread`, `language`, `cover`, and the viewport fields in the same JSON body. Supply manual viewport dimensions as decimal strings. Extraction takes exactly one asset.
- A JSON build request generates the EPUB synchronously and returns `{filename, url}` after the file has been saved in private storage. Navigate to the short-lived signed URL to download the EPUB with its filename and `application/epub+zip` content type. The URL grants access to anyone who has it until it expires. A fresh build can reuse the same confirmed inputs while the project session is valid. Multipart builds return the EPUB in the response.

- A JSON extraction returns `{project, archive, filename, url, title, readingDirection, spreadStartIndex, images: [{id, name, size, mimeType}]}` after the ZIP and images have been written to private storage. Images are listed in spine order. The signed `url` downloads the ZIP as `application/zip`. Multipart extraction still returns the ZIP and EPUB metadata headers.
- `GET /api/v1/uploads/download?project=…&asset=…` redirects to a fresh signed URL for one image or the archive under the same session. `POST /api/v1/uploads/download` takes `{project, assets: [id]}` and returns `{filename, url}` for a ZIP of the selected images in request order. The project must still be active to resolve its references. Signed URLs remain valid until their own deadline, and the bucket lifecycle removes temporary bytes.
- To reuse extracted images in a JSON build, list their IDs alongside any confirmed uploads in `assets`, and set `sources` to an object mapping each extracted image ID to its Extract project ID. Use a fresh Build project UUID when there are no new uploads. The source projects and the Build project must belong to the same upload session.
- Extraction also bounds archives to 2,048 entries, 512 MiB of uncompressed data, 64 MiB per entry, and 1 MiB per package, container, or XHTML entry. Direct extraction returns at most 256 image references. Configured upload, image, page, and timeout limits still apply.

## Limitations

`next start` serves HTTP/1.1 only, without cleartext HTTP/2 (h2c). Behind a platform that caps the size of HTTP/1.1 requests, such as Cloud Run's 32 MiB, multipart uploads stop at that cap. Direct uploads send file bodies to the bucket.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Released under the [Apache License 2.0](LICENSE).
