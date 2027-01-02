# Changelog

## [2.4.2](https://github.com/publira/epub-web/compare/v2.4.1...v2.4.2) (2027-01-02)


### Dependencies

* **deps:** update module github.com/aws/smithy-go to v1.34.0 ([#847](https://github.com/publira/epub-web/issues/847)) ([1126377](https://github.com/publira/epub-web/commit/11263771d0a39abadb74e83d583ba33953db1c8d))

## [2.4.1](https://github.com/publira/epub-web/compare/v2.4.0...v2.4.1) (2027-01-02)


### Dependencies

* **deps:** update aws-sdk-go-v2 monorepo ([#844](https://github.com/publira/epub-web/issues/844)) ([39c398b](https://github.com/publira/epub-web/commit/39c398b25618ac902c9c0eab2acb4dea738f3214))
* **deps:** update dependency @publira/comic-viewer to v1.0.3 ([#814](https://github.com/publira/epub-web/issues/814)) ([004a5f8](https://github.com/publira/epub-web/commit/004a5f85d8bc8586f8d473480a7e9690bd7d235e))
* **deps:** update dependency @publira/intl to v0.1.3 ([#760](https://github.com/publira/epub-web/issues/760)) ([dca35e7](https://github.com/publira/epub-web/commit/dca35e7463b85638d70f19ac2e37cd396e1f5488))
* **deps:** update dependency @tanstack/react-query to v5.109.0 ([#846](https://github.com/publira/epub-web/issues/846)) ([53c3206](https://github.com/publira/epub-web/commit/53c320607021f1e9798ba65957356c0303efde32))
* **deps:** update dependency lucide-react to v1.96.0 ([#832](https://github.com/publira/epub-web/issues/832)) ([521e69a](https://github.com/publira/epub-web/commit/521e69aa733a6648afeb30b7cefbe64a17c23120))
* **deps:** update module github.com/aws/smithy-go to v1.32.1 ([#815](https://github.com/publira/epub-web/issues/815)) ([b7d01eb](https://github.com/publira/epub-web/commit/b7d01ebb537128f90b4be052adecc27de217a0c4))
* **deps:** update module github.com/aws/smithy-go to v1.33.0 ([#837](https://github.com/publira/epub-web/issues/837)) ([95ef326](https://github.com/publira/epub-web/commit/95ef326cd1b1941e21ebab9d8231da55309ad7a5))

## [2.4.0](https://github.com/publira/epub-web/compare/v2.3.0...v2.4.0) (2026-12-23)


### Features

* **build:** import ZIP, CBZ, and image folders ([#807](https://github.com/publira/epub-web/issues/807)) ([dfb30c5](https://github.com/publira/epub-web/commit/dfb30c57cf55bee02a20f34180714d01531379a5))
* **cbz:** export comic archives from Build and Extract ([#813](https://github.com/publira/epub-web/issues/813)) ([9d7bf4a](https://github.com/publira/epub-web/commit/9d7bf4a1e69481dafd6d5967b80b454fbbaf5e8e))


### Bug Fixes

* **editor:** keep keys pressed right after picking up an item ([#812](https://github.com/publira/epub-web/issues/812)) ([916914a](https://github.com/publira/epub-web/commit/916914a01309633df023247a2805baf61dfa47a4))
* **i18n:** avoid middle dots for lists in the Japanese copy ([#811](https://github.com/publira/epub-web/issues/811)) ([8407c41](https://github.com/publira/epub-web/commit/8407c412fc7448257b2659207f0e56d4374b993a))

## [2.3.0](https://github.com/publira/epub-web/compare/v2.2.0...v2.3.0) (2026-12-23)


### Features

* **build:** arrange the editor around the page workspace and settings ([#790](https://github.com/publira/epub-web/issues/790)) ([8863250](https://github.com/publira/epub-web/commit/88632500926738b1d671c00b767d4e9994cb642d))
* **build:** show the pages in a numbered, navigable grid ([#800](https://github.com/publira/epub-web/issues/800)) ([d4f2df6](https://github.com/publira/epub-web/commit/d4f2df6c00751ab39fccf5f950bed14f960dd888))
* **upload:** encrypt Build images before direct uploads ([#783](https://github.com/publira/epub-web/issues/783)) ([5e5a53f](https://github.com/publira/epub-web/commit/5e5a53f721deb1e7a4fbde037cff7a254fbea260))


### Bug Fixes

* **build:** filter downscaled pages and rotate into concrete rasters ([#786](https://github.com/publira/epub-web/issues/786)) ([40703c3](https://github.com/publira/epub-web/commit/40703c39d5938b09545ca52435f4b20c6dbb92d0))
* **build:** leave the page thumbnails to scrolling with a pen ([#806](https://github.com/publira/epub-web/issues/806)) ([1b25e67](https://github.com/publira/epub-web/commit/1b25e6757c1c4cefade104020dc5b6f6bb2163b3))
* **build:** omit the cover landmark when a build has no cover ([#801](https://github.com/publira/epub-web/issues/801)) ([2c323e1](https://github.com/publira/epub-web/commit/2c323e1f42bce6ee68852edefa5185162a6bc9d4))
* **build:** restore the page previews after a mode switch ([#796](https://github.com/publira/epub-web/issues/796)) ([44cca99](https://github.com/publira/epub-web/commit/44cca999304d56fb0f8c77f708b5efd8a79384e3))
* **build:** validate the title, authors and language ([#789](https://github.com/publira/epub-web/issues/789)) ([da2c6fc](https://github.com/publira/epub-web/commit/da2c6fc3cd46ef9172cda1984061d033e96cd8ed))
* **build:** write 8-bit pages as 8-bit PNGs ([#803](https://github.com/publira/epub-web/issues/803)) ([ff3da21](https://github.com/publira/epub-web/commit/ff3da21bec30e93fd5dca7655a312fc1f1e14a75))
* stop build and extract work promptly on cancellation ([#797](https://github.com/publira/epub-web/issues/797)) ([d0c82dd](https://github.com/publira/epub-web/commit/d0c82dd782119b8207f91cc961d0fc4a396fa452))
* **storage:** align S3 and GCS revision errors and output cleanup ([#798](https://github.com/publira/epub-web/issues/798)) ([d103e77](https://github.com/publira/epub-web/commit/d103e774fe80640c8ad6d09122de3b1525d224b3))
* **storage:** read objects without a revision from GCS ([#804](https://github.com/publira/epub-web/issues/804)) ([f91eb17](https://github.com/publira/epub-web/commit/f91eb17f79b73a9fc0fe25e6cf8344e4acaccc5a))

## [2.2.0](https://github.com/publira/epub-web/compare/v2.1.1...v2.2.0) (2026-12-22)


### Features

* **build:** edit pages consecutively and name the EPUB pages they become ([#782](https://github.com/publira/epub-web/issues/782)) ([5819c31](https://github.com/publira/epub-web/commit/5819c312a0be451885ec5c18558eb680e6582635))
* **extract:** keep results in a workspace with source and selection controls ([#779](https://github.com/publira/epub-web/issues/779)) ([e6b4e6d](https://github.com/publira/epub-web/commit/e6b4e6d246f19c62685e36ae16fcadaa633b2306))


### Dependencies

* **deps:** update aws-sdk-go-v2 monorepo ([#730](https://github.com/publira/epub-web/issues/730)) ([aa97573](https://github.com/publira/epub-web/commit/aa97573dbf463eea76a5514bd09fe25a01c14c19))
* **deps:** update aws-sdk-go-v2 monorepo ([#745](https://github.com/publira/epub-web/issues/745)) ([8dd32a0](https://github.com/publira/epub-web/commit/8dd32a0dfe1ac827873f60a2076ddfc1c389f2b9))
* **deps:** update aws-sdk-go-v2 monorepo ([#780](https://github.com/publira/epub-web/issues/780)) ([ada8d09](https://github.com/publira/epub-web/commit/ada8d095ea9310769018829912d2883d630a7ee7))
* **deps:** update dependency @publira/comic-viewer to v1.0.2 ([#765](https://github.com/publira/epub-web/issues/765)) ([0f002c1](https://github.com/publira/epub-web/commit/0f002c1cf2e227b6976bc231a3a72232572bb6ec))
* **deps:** update dependency @tanstack/react-query to v5.108.9 ([#766](https://github.com/publira/epub-web/issues/766)) ([4fc828e](https://github.com/publira/epub-web/commit/4fc828eef1bd290954a0fdfb59fe165af1386e50))
* **deps:** update dependency lucide-react to v1.94.0 ([#768](https://github.com/publira/epub-web/issues/768)) ([6e20497](https://github.com/publira/epub-web/commit/6e204973dce29b8a910857492d2e4759bebe510c))
* **deps:** update dependency next to v16.5.2 ([#746](https://github.com/publira/epub-web/issues/746)) ([69670a2](https://github.com/publira/epub-web/commit/69670a24c6e37408061c10f2ea171b22358727fe))
* **deps:** update dependency next to v16.5.3 ([#761](https://github.com/publira/epub-web/issues/761)) ([a203ee9](https://github.com/publira/epub-web/commit/a203ee98d34465f45a8894e384414f0185741314))
* **deps:** update module cloud.google.com/go/auth to v0.24.8 ([#748](https://github.com/publira/epub-web/issues/748)) ([b8fd3a1](https://github.com/publira/epub-web/commit/b8fd3a19525dcbd06682f064107740a80ba96ab3))
* **deps:** update module cloud.google.com/go/storage to v1.72.0 ([#754](https://github.com/publira/epub-web/issues/754)) ([991ca0f](https://github.com/publira/epub-web/commit/991ca0f97c2168fa142116ea68aaf2ae395f109d))
* **deps:** update module github.com/aws/smithy-go to v1.31.0 ([#720](https://github.com/publira/epub-web/issues/720)) ([7dba6d5](https://github.com/publira/epub-web/commit/7dba6d55e921005e2e60808e8aec5eecd44ab174))
* **deps:** update module github.com/aws/smithy-go to v1.32.0 ([#770](https://github.com/publira/epub-web/issues/770)) ([a58c808](https://github.com/publira/epub-web/commit/a58c8080f8e3763903d113686b19864c4effc0c9))


### Bug Fixes

* **api:** make conversion resource limits configurable ([#738](https://github.com/publira/epub-web/issues/738)) ([7e330ec](https://github.com/publira/epub-web/commit/7e330ec32514ffa8d95c6f2b03742c35343f79ad))
* **build:** keep the cover enabled when its chosen image is removed ([#775](https://github.com/publira/epub-web/issues/775)) ([44a13f8](https://github.com/publira/epub-web/commit/44a13f8f0e17870c95c6e7969bd4b7d8d0ebf915))
* **editor:** explain drafts that no longer match the editor schema ([#774](https://github.com/publira/epub-web/issues/774)) ([d2d72da](https://github.com/publira/epub-web/commit/d2d72da9c9cb57ef1f328b459b1bd87ddcde27e5))
* **editor:** keep editing during draft checks ([#739](https://github.com/publira/epub-web/issues/739)) ([2b20493](https://github.com/publira/epub-web/commit/2b204930cea5472d5f8eaf1e8087294a4ec79d8c))
* **editor:** limit only keepalive draft saves to 60 KiB ([#776](https://github.com/publira/epub-web/issues/776)) ([720fa18](https://github.com/publira/epub-web/commit/720fa1894c25d863ad13a7472a499782348af48c))
* **editor:** localize screen reader feedback ([#743](https://github.com/publira/epub-web/issues/743)) ([447a660](https://github.com/publira/epub-web/commit/447a660b2484fc0035eb2f7517bc9ca0edbb7783))
* **extract:** enforce the Build limits when adding extracted images ([#781](https://github.com/publira/epub-web/issues/781)) ([afd8a10](https://github.com/publira/epub-web/commit/afd8a100bbe71197f59c7ea72ec1a52cc909a9b6))
* **i18n:** upgrade @publira/intl to v0.1.2 and discover locale catalogs ([#758](https://github.com/publira/epub-web/issues/758)) ([25140c9](https://github.com/publira/epub-web/commit/25140c9f79df238a11effa1456fc4d44142ad445))
* **preview:** keep comic viewer navigation visible ([#744](https://github.com/publira/epub-web/issues/744)) ([a3f947f](https://github.com/publira/epub-web/commit/a3f947f08cb7f72f2eaca058204f2a312e9e4e6f))

## [2.1.1](https://github.com/publira/epub-web/compare/v2.1.0...v2.1.1) (2026-12-15)


### Dependencies

* **deps:** update aws-sdk-go-v2 monorepo ([#716](https://github.com/publira/epub-web/issues/716)) ([def5a71](https://github.com/publira/epub-web/commit/def5a71f3e1c5ef8d22e6de029683f9840fe76ca))
* **deps:** update module cloud.google.com/go/auth to v0.24.7 ([#711](https://github.com/publira/epub-web/issues/711)) ([23ed113](https://github.com/publira/epub-web/commit/23ed11380407685903c6bf6312eb26234434fbfc))
* **deps:** update module github.com/aws/smithy-go to v1.30.1 ([#712](https://github.com/publira/epub-web/issues/712)) ([0181ea5](https://github.com/publira/epub-web/commit/0181ea5d8ff024036bfc6d434f7a7a315a59a622))
* **deps:** update module google.golang.org/api to v0.319.0 ([#717](https://github.com/publira/epub-web/issues/717)) ([fd5cb61](https://github.com/publira/epub-web/commit/fd5cb610d9da2aeef99f3c84d4a0e2c0669c9d0e))


### Bug Fixes

* **api:** read request bodies before taking conversion slots ([#715](https://github.com/publira/epub-web/issues/715)) ([0ca24e1](https://github.com/publira/epub-web/commit/0ca24e1aaefbc361d6cac217f8c77043cab2b214))
* **build:** align automatic page placement around splits ([#703](https://github.com/publira/epub-web/issues/703)) ([a27315c](https://github.com/publira/epub-web/commit/a27315cc195663b9abe4c251f7ad820c94d19d76))
* **build:** preserve metadata row identity and localize untitled books ([#718](https://github.com/publira/epub-web/issues/718)) ([9be61cd](https://github.com/publira/epub-web/commit/9be61cd61bd74d59e0e46f25e994b5647abd4dea))
* **extract:** store extracted images with their identified content type ([#714](https://github.com/publira/epub-web/issues/714)) ([1842f3f](https://github.com/publira/epub-web/commit/1842f3f4827e4819d304fa58f4e5dff5b08a0880))
* **logging:** report causes of upload and conversion failures ([#707](https://github.com/publira/epub-web/issues/707)) ([28db8c0](https://github.com/publira/epub-web/commit/28db8c0f32b2e447a1a682b0045a2eeed3ce80be)), refs [#693](https://github.com/publira/epub-web/issues/693)
* **storage:** reuse S3 clients across requests ([#708](https://github.com/publira/epub-web/issues/708)) ([fe367f1](https://github.com/publira/epub-web/commit/fe367f10f11e20d32bf7f350d27015606a60d2c6))
* **upload:** bound upload session admission per client ([#713](https://github.com/publira/epub-web/issues/713)) ([411297d](https://github.com/publira/epub-web/commit/411297d0b4e9d05c9176a6947b45a28c8c7cac15))
* **upload:** fit full draft and extraction manifests ([#709](https://github.com/publira/epub-web/issues/709)) ([5283bc2](https://github.com/publira/epub-web/commit/5283bc23addd2d86c30b0d938d758a0f47efa3ff))
* **upload:** prevent editing from exhausting session allowances ([#705](https://github.com/publira/epub-web/issues/705)) ([e23be03](https://github.com/publira/epub-web/commit/e23be0360ab6f1cdbf930db77faf6bfd62bd4f38))

## [2.1.0](https://github.com/publira/epub-web/compare/v2.0.0...v2.1.0) (2026-12-14)


### Features

* **build:** add chapter navigation to EPUBs ([#656](https://github.com/publira/epub-web/issues/656)) ([90c141b](https://github.com/publira/epub-web/commit/90c141b6641456e64e0322acf46616c24203c8ab))
* **build:** add image resolution and compression presets ([#646](https://github.com/publira/epub-web/issues/646)) ([71491d9](https://github.com/publira/epub-web/commit/71491d9c284bd493ba91a3ec824272cbe13cbfdc))
* **build:** add image spread and placement overrides ([#645](https://github.com/publira/epub-web/issues/645)) ([742b424](https://github.com/publira/epub-web/commit/742b42453f39366ea0fe9758d9f19f83682b3777))
* **build:** add non-destructive page editing ([#657](https://github.com/publira/epub-web/issues/657)) ([b62fb8a](https://github.com/publira/epub-web/commit/b62fb8a693d3705647e9855170d7c5356436f409))
* **build:** add optional raster normalization for fixed-layout EPUBs ([#642](https://github.com/publira/epub-web/issues/642)) ([c1c0c0b](https://github.com/publira/epub-web/commit/c1c0c0b47bf27cd736e9da98ddea4ff21aa78b00))
* **build:** download generated EPUBs from object storage ([#637](https://github.com/publira/epub-web/issues/637)) ([e54aa7e](https://github.com/publira/epub-web/commit/e54aa7ebeae8e4241ccea5213ec063599c318fee))
* **build:** normalize fixed-layout page viewports ([#633](https://github.com/publira/epub-web/issues/633)) ([4f6c95d](https://github.com/publira/epub-web/commit/4f6c95d28ecc98121ceeeac9ca47c3ca5e54e7a7))
* **build:** save reusable settings presets ([#664](https://github.com/publira/epub-web/issues/664)) ([4d03e0e](https://github.com/publira/epub-web/commit/4d03e0ec0f2c5732a10f17bbcc2cc6ec02da4ac6))
* **build:** validate publication profiles ([#661](https://github.com/publira/epub-web/issues/661)) ([884bab5](https://github.com/publira/epub-web/commit/884bab52f34b38cf5f644d66ecfb1c075e4acbe0))
* **editor:** recover temporary editing drafts ([#653](https://github.com/publira/epub-web/issues/653)) ([304c8fe](https://github.com/publira/epub-web/commit/304c8fec8c8a0c5a6b1198c141946cc205c74d8a))
* **editor:** streamline the EPUB conversion interface ([#671](https://github.com/publira/epub-web/issues/671)) ([8c5dbf4](https://github.com/publira/epub-web/commit/8c5dbf45781dfe8713c199e4ddb8e2c5e4d58f6e))
* **epub:** inspect structure and reader compatibility ([#652](https://github.com/publira/epub-web/issues/652)) ([f5908a5](https://github.com/publira/epub-web/commit/f5908a5c43c0f4dc22cbc2e6bc895a246dd5146c))
* **epub:** preserve metadata when rebuilding extracted books ([#648](https://github.com/publira/epub-web/issues/648)) ([e2338f2](https://github.com/publira/epub-web/commit/e2338f2b87960062d47b2a01ce6f34732d1f108b))
* **extract:** deliver extracted images from object storage ([#638](https://github.com/publira/epub-web/issues/638)) ([b4497bf](https://github.com/publira/epub-web/commit/b4497bfe8bb150c149cd3ec2b703cf2ab08b10d3))
* **storage:** add temporary S3 object storage ([#632](https://github.com/publira/epub-web/issues/632)) ([da4e7b6](https://github.com/publira/epub-web/commit/da4e7b6574c42fb867999efef8f24fbbbfcf3ef6))
* **storage:** support Google Cloud Storage for temporary uploads ([#659](https://github.com/publira/epub-web/issues/659)) ([4753925](https://github.com/publira/epub-web/commit/4753925898a9257b6cddb6b3222e5d0e59af5ee1))
* **upload:** add anonymous direct upload sessions ([#635](https://github.com/publira/epub-web/issues/635)) ([000b0b2](https://github.com/publira/epub-web/commit/000b0b2bd2951e59e364b055fe49180b8b835653))
* **upload:** disclose and delete temporary projects ([#639](https://github.com/publira/epub-web/issues/639)) ([cbea554](https://github.com/publira/epub-web/commit/cbea554e18220f925d8d37524a67956ca3378000))


### Bug Fixes

* **build:** cache thumbnail-sized page previews ([#649](https://github.com/publira/epub-web/issues/649)) ([6499304](https://github.com/publira/epub-web/commit/64993040bb8a0e070a9e7cf38050ddf3c55c758e))
* **deps:** update module cloud.google.com/go/auth to v0.24.6 ([#662](https://github.com/publira/epub-web/issues/662)) ([ae9236d](https://github.com/publira/epub-web/commit/ae9236d23c54fe0dbe6ff5b608d443cca44d86ae))
* **deps:** update module github.com/aws/smithy-go to v1.30.0 ([#640](https://github.com/publira/epub-web/issues/640)) ([453b5d9](https://github.com/publira/epub-web/commit/453b5d908a8ede1511eafe9425b192eb84dc3f9e))
* **deps:** update module google.golang.org/api to v0.318.0 ([#663](https://github.com/publira/epub-web/issues/663)) ([3dcbf5e](https://github.com/publira/epub-web/commit/3dcbf5e9e0ea11cbadc889c4044655af15cfe756))
* **editor:** restore mode tab spacing and selection styling ([#660](https://github.com/publira/epub-web/issues/660)) ([ca76748](https://github.com/publira/epub-web/commit/ca76748463756da03aaf1bfa83aa3a6d4160c4ad))
