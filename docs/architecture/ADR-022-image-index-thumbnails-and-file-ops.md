# ADR-022: 단일 이미지 색인, 썸네일 캐시, 페이지 규칙, 파일 명령 복구, 메타데이터 호환

- 날짜: 2026-12-04 (검토 비서 `Claude Fable 5.2 high` 교차 검토 22건 + 사용자 확정 시 9개 안전장치 반영)
- 상태: 확정 (2026-12-04, 결정 30)
- 기반: [4단계 문서](../의도/새%20생성%20화면%20적용/04%20이미지%20색인과%20파일.md), [계획](../의도/새%20생성%20화면%20적용/계획.md) 2절 5번, [결정 기록](../의도/새%20생성%20화면%20적용/결정%20기록.md) (결정 5·6·13·14·23·25·29), [0단계 기록과 설계안](../의도/새%20생성%20화면%20적용/00%20기준선과%20검증%20장치%20-%20기록과%20설계안.md), [성능 문샷 인사이트](../의도/새%20생성%20화면%20적용/성능%20문샷%20인사이트.md), [ADR-021](ADR-021-workbench-data-model-and-real-folders.md)
- 범위: 단일 이미지 색인 저장소 및 기존 4개 기록 마이그레이션, `ArtifactRepository`·`SceneDocument.artifactRefs`·MCP/R2 계약 경계, 디스크 폴더 스캔, 썸네일 생성 엔진·캐시 수명·전달 경로·우선순위 스케줄러, 페이지 장수 및 열 수 전환 앵커 규칙, 미파싱 메타데이터 처리, 파일·폴더·휴지통 명령의 Write-Ahead 복구, 외부 이미지 메타데이터 파서 확장 및 새 모델 변환기

## 배경

1.5.1까지의 NAI Blue는 이미지 기록을 네 곳(① `nai-blue-organizer-artifacts` 산출물 레코드, ② `SceneDocument.scenes[].artifactRefs` 및 `legacyImagePresentation`, ③ 최근 생성 기록, ④ `nai-blue-library` 라이브러리 스토어)에 나누어 보관한다. 이 구조는 다음 네 가지 병목을 일으킨다.

1. **시작 시간 비례 증가**: `scene-authority-runtime.ts:299-358`이 앱 시작마다 모든 씬의 모든 `artifactRefs`에 대해 DB 조회와 경로 해석을 전수 수행한다.
2. **씬 문서 비대화**: `indexeddb-scene-repository.ts:352-370`은 씬 문서 컬렉션 전체를 JSON 문자열 하나로 직렬화하므로, 이미지가 1장 늘 때마다 전체 씬 문서가 다시 쓰인다.
3. **썸네일 캐시 부재와 검색 한계**: 그리드가 원본 PNG/WebP를 매번 디코딩하고, 산출물 레코드에 프롬프트·시드·모델·해상도가 없어 DB 인덱스 기반 정렬·검색이 불가능하다.
4. **파일·폴더 명령 불완전**: `library-file-renamer.ts`는 라이브러리 항목만 고쳐 산출물 경로와 어긋나고, `apply-folder-changes.ts:49, 78-89`는 결과물이 들어 있는 폴더의 경로 변경을 아예 차단(`UNSUPPORTED`)한다.

4단계에서는 이를 **단일 이미지 색인과 네이티브 파생 파이프라인**으로 재설계하되, 0단계 합격 기준(3,000장 기준 1페이지 조회·정렬 100ms 이내, 웜 캐시 페이지 전환 200ms 이내, 100장 vs 3,000장 시작 시간 중앙값 차이 100ms 이내, 설치본 1.5.1 무변경 및 MCP/R2 계약 보존)을 만족해야 한다.

---

## 실측 벤치마크 요약 (2026-12-04)

결정 항목 1·2·4는 `E:\AI_Project_Library\assets\nais-output`의 실제 이미지 3,000장 임시 사본(PNG 1,831장 · WebP 1,168장 · JPG 1장, 원본 3,138파일 / 4,511,090,122바이트 무변경 확인)과 동일 비율 층화 표본 1,000장(PNG 610 · WebP 389 · JPG 1) 실측에 근거한다.

- **측정 환경**: Windows 11 (`10.0.26300`), Intel Core Ultra 9 285K (24스레드), RAM 63.4 GB, Rust `1.93.0` (`--release`), Microsoft Edge Chromium (Playwright, WebView2 동일 엔진).
- **측정 한계**: 아래 수치는 고사양 데스크톱 1대의 프로세스 내 DB 조회(Tauri IPC 직렬화 ~0.5~1.5 ms 별도)와 로컬 HTTP 경유 렌더 측정이다. 실제 `convertFileSrc`(`assetProtocol`) 경로, 파일 해시 계산 포함, WebView2 프레임 간격은 4단계 구현 완료 시 **QA 실앱(`NAI-Blue-QA.exe`)**에서 재측정해 완료 기준으로 검증한다.
- **모바일 실기(`s24-ultra`) 상태**: 측정 시점 `adb devices` 미연결(0대). 4단계 문서 지침에 따라 데스크톱 실측값과 보수적 모바일 상한으로 규칙을 정하고, **13단계(모바일)에서 `s24-ultra` 실기 재측정으로 최종 보정**한다(INDEX '확인 대기'에 기록).

### 측정 A. 3,000장 색인 비교 (Rust SQLite WAL+FTS5 vs IndexedDB, 프로세스 내 조회 시간)

| 항목 | Rust SQLite (`rusqlite` bundled, WAL+FTS5) | IndexedDB (Edge/WebView2, 복합 인덱스) | 비고 |
|---|---:|---:|---|
| 3,000장 일괄 적재 (단일 트랜잭션) | **65.27 ms** (DB 8.37 MB) | 118.10 ms | 1.8배 빠름 |
| 콜드 오픈 + 1페이지 조회 (100장 vs 3,000장, p50) | **0.885 ms / 0.961 ms** (차이 0.08 ms) | 1.80 ms / 1.80 ms (차이 0.00 ms) | 둘 다 O(1) |
| 1페이지 조회 (24장, `created_at DESC`, p50 / p95) | **0.101 ms / 0.180 ms** | 2.50 ms / 4.60 ms | 프로세스 내 25배 (IPC 별도) |
| 10페이지 조회 (offset 216, p50 / p95) | **0.058 ms / 0.083 ms** | 2.00 ms / 2.50 ms | 프로세스 내 34배 |
| 50페이지 조회 (offset 1,176, p50 / p95) | **0.110 ms / 0.155 ms** | 2.80 ms / 3.40 ms | 프로세스 내 25배 |
| 정렬 전환 — 이름순 / 시드순 (p50) | **0.052 ms / 0.046 ms** | 1.90 ms / 1.60 ms | 프로세스 내 35배 |
| 프롬프트 검색 `"blue hair"` (p50 / p95 / max) | **1.178 / 1.605 / 2.067 ms** (FTS5) · **2.168 / 2.497 / 3.098 ms** (`LIKE`) | 66.00 / 74.60 / 74.90 ms (전수 스캔) | FTS5 56배 · `LIKE` 30배 |
| 프롬프트 검색 `"1girl"` (p50 / p95 / max) | **0.971 / 1.469 / 1.634 ms** (FTS5) | 66.40 / 76.00 / 79.00 ms (전수 스캔) | FTS5 68배 |
| 3,000장 백업 시간 | **5.75 ms** (JSON 1.22 MB) · **24.62 ms** (`VACUUM INTO`) | 72.60 ms (JSON 3.41 MB) | 12.6배 빠름 |
| 디스크 3,000파일 스캔 (`read_dir`+`stat`, p50 / max) | **1.006 ms / 1.287 ms** (적재 65.27 ms 별도) | (JS 단독 불가, IPC 경유 필수) | 스캔 자체는 1ms대 |

### 측정 B. 1,000장 썸네일 생성 비교 (320px 장변, 층화 실표본 PNG 610 + WebP 389 + JPG 1)

| 지표 | Rust (`image` + `fast_image_resize`, JPEG q=82) | WebView (`createImageBitmap` + `OffscreenCanvas`, WebP q=82) | 비고 |
|---|---|---|---|
| 1스레드/1동시 (1,000장, 오류 0) | **18.20초** (18.20 ms/장, 단건 p50 17.27 ms) | 32.49초 (32.49 ms/장, 단건 p50 30.9 ms) | Rust 1.8배 빠름 |
| 2스레드/2동시 (1,000장, 오류 0) | **6.95초** (6.95 ms/장, 단건 p50 12.98 ms) | 15.89초 (15.89 ms/장, 단건 p50 29.8 ms) | Rust 2.3배 빠름 |
| 4스레드/4동시 (1,000장, 오류 0) | **3.47초** (**3.47 ms/장**, 단건 p50 12.78 ms, CPU 13.5 ms/장) | 10.49초 (10.49 ms/장, 단건 p50 40.2 ms, max 401.2 ms) | **Rust 3.0배 빠름** |
| 백그라운드 1,000장 생성 중 간섭 | 별도 네이티브 스레드 실행(JS 스레드 미점유), 동시 SQLite 페이지 조회 p50 **0.120 ms** / max **0.641 ms** | 메인 스레드 이벤트 루프 지연 p95 **14.1 ms** / max **344.6 ms** (120Hz 8.3ms 예산 초과) | WebView 프레임 간격은 QA 실앱에서 추가 확인 |
| 출력 크기 (1,000장 / 장당 평균) | 22.53 MB / 22.5 KB | 15.56 MB / 15.6 KB | WebP가 ~30% 작음 |

### 측정 C. 페이지 장수별 콜드 캐시 생성 및 웜 캐시 페이지 렌더 (데스크톱)

| 페이지 장수 | 열 수별 줄 수 (`2열 / 4열 / 8열`) | 콜드 캐시 썸네일 생성 — Rust 4스레드 (p50 / max) | 콜드 캐시 썸네일 생성 — WebView 4동시 (p50 / max) | 웜 캐시 페이지 렌더 (`<img>` 디코드 + 2 rAF, p50 / p95 / max) | 콜드 합산 참고 (Rust p50+웜 p50 / max+max) |
|---:|---|---:|---:|---:|---:|
| **12장** | **6줄** / 3줄 / 1.5줄 | **55.1 / 62.5 ms** | 140.2 / 153.2 ms | **25.0 / 30.5 / 30.5 ms** | ~80.1 / 93.0 ms |
| 16장 | 8줄 / 4줄 / 2줄 | 49.2 / 64.1 ms | 187.3 / 197.7 ms | 24.4 / 25.7 / 25.7 ms | ~73.6 / 89.8 ms |
| **24장** | 12줄 / **6줄** / 3줄 | **73.6 / 100.1 ms** | 262.7 / 279.9 ms | **25.1 / 34.1 / 34.1 ms** | ~98.7 / 134.2 ms |
| 32장 | 16줄 / 8줄 / 4줄 | 93.5 / 108.7 ms | 338.0 / 376.3 ms | 25.9 / 33.4 / 33.4 ms | ~119.4 / 142.1 ms |
| **48장** | 24줄 / 12줄 / **6줄** | **138.1 / 156.3 ms** | 529.6 / 533.8 ms | **46.4 / 52.4 / 52.4 ms** | ~184.5 / 208.7 ms |
| 64장 | 32줄 / 16줄 / 8줄 | 182.1 / 211.6 ms | (로컬 HTTP 부하 한계) | 44.5 / 55.3 / 55.3 ms | ~226.6 / 266.9 ms |
| 96장 | 48줄 / 24줄 / 12줄 | 284.9 / 321.4 ms | (로컬 HTTP 부하 한계) | 61.9 / 80.5 / 80.5 ms | ~346.8 / 401.9 ms |

---

## 결정 항목 7건

### 1. 이미지 색인을 둘 곳, 기존 기록·MCP·R2 계약 경계, 백업·복구

**현재 상황과 이유**
이미지 색인은 3,000장 규모에서 폴더별 페이지 조회, 다중 정렬(생성 시각·파일명·시드·모델), 프롬프트·태그 검색, `대기열 결과`/`새 결과 N` 상태 복원을 100ms 이내에 처리해야 한다. 동시에 기존 앱의 17개 소비처(MCP `validateImageSource`, R2 업로드, 대기열 복구 등)가 `ArtifactRepository` (`nai-blue-organizer-artifacts`)에 의존하고, MCP `scene.resolve_many`와 `workspace.get_snapshot`(`agent-authoring.ts:52-53, 126`)가 씬별 산출물 목록과 개수를 읽는다.

- **가. Rust 측 SQLite(`rusqlite` bundled, WAL + 커버링 인덱스 + FTS5) + 프론트엔드 `ImageIndexPort` 추상화 (권장)**
  - **저장 위치와 스코프 격리**: `<AppData>/<identifier>/index/image-index.sqlite3` (설치본 `blue.bluehair.naiblue`, QA `blue.bluehair.naiblue.qa`, Android 앱 전용 폴더가 자동 격리된다). 현재 `tauri.conf.json:32`의 `assetProtocol.scope`가 `$APPDATA/**`로 넓게 열려 있어 렌더러가 DB 파일에 직접 접근할 여지가 있으므로, 4단계 구현 시 `assetProtocol` 스코프에서 `index/`를 제외할 수 있는지(또는 앱 전용 하위 스코프만 허용) 점검해 DB 노출을 차단한다.
  - **테이블 구조(목록·상세·다대다 씬 연결·저널 분리)**:
    - `images` (경량 목록·정렬·필터 행):
      `id`, `folder_id`, `primary_scene_id`, `file_name`, `file_name_norm`(정렬 전용 키), `file_path`, `path_key`(플랫폼별 정규화 키: Windows `/` 통일+소문자, POSIX `/` 통일+대소문자 유지), `file_size`, `mtime_ms`, `created_at`, `width`, `height`, `format` (`'png' | 'webp' | 'jpeg'`), `content_sha256` (전체 64자리 hex, 지연 계산 가능), `seed`, `model`, `source` (`'app' | 'external'`), `production_run_id`, `production_job_key`, `excluded`, `seen`, `favorite`, `state` (`'active' | 'trashed' | 'missing'`), `trashed_at`, `missing_since`, `original_file_path`, `meta_status` (`'pending' | 'pending_stealth' | 'parsed' | 'none' | 'error'`), `meta_updated_at`, `thumb_key`, `thumb_ext`, `thumb_rev`, `sidecar_path`, `artifact_id`, `source_job_id`.
    - `image_scene_links` (`scene_id`, `image_id`, `created_at`, `PRIMARY KEY(scene_id, image_id)`): 한 이미지가 여러 씬에 연결된 레거시 데이터가 있어도 손실 없이 보존하며, 씬별 조회와 MCP 집계를 커버링 인덱스로 처리한다.
    - `image_details` (`image_id`, `prompt`, `negative_prompt`, `parsed_params_json`, `raw_format`).
    - `image_fts` (FTS5 **`tokenize='trigram'`**): `image_id`, `prompt`, `negative_prompt`, `file_name`, `model`. NovelAI의 밑줄 결합 Danbooru 태그(`blue_hair`, `school_uniform`), 부분 태그 검색(`twint`, `blue_h`), CJK 3글자 이상 검색을 토큰 분리 왜곡 없이 처리한다. 1~2글자 단문 질의는 `image_details` `LIKE` 폴백(3,000장 실측 2.17ms)으로 100% 부분 일치를 보존한다.
    - `folder_scan_state`, `thumb_cache`, `file_op_journal`.
  - **`ArtifactRepository`·R2·MCP와의 명확한 역할 분리**:
    - **`ArtifactRepository` (`nai-blue-organizer-artifacts`)는 읽기 전용으로 동결하지 않는다.** 앱이 새 이미지를 생성할 때는 기존대로 불변 탄생 기록(`ArtifactRecord`: 전체 `contentChecksum`, `size`, `format`, R2 업로드 이력, 사이드카 해시)을 기록하므로 MCP `validateImageSource`, R2 업로드, 대기열 복구가 100% 그대로 동작한다.
    - 동시에 저장 직후 **SQLite `images`**에도 `artifact_id`, `content_sha256`, `format`, 씬 연결(`image_scene_links`), 썸네일 키를 즉시 적재한다(수집 시점 파생).
    - **현재 디스크 위치의 단일 권위**: `ArtifactRecord.original.file`은 불변 탄생 경로(`assertArtifactOriginalUnchanged` 보존)로 두고, 파일 이름 변경·이동 후의 **현재 파일 경로는 SQLite `images.file_path`가 단일 권위**를 갖는다. `saved-artifact-image.ts` 등 `artifactId`로 현재 파일을 읽는 경로는 SQLite `images(artifact_id)`를 먼저 조회하고 없을 때만 `ArtifactRecord.original.file`로 폴백한다.
  - **`SceneDocument.artifactRefs` 완전 분리 및 MCP 일괄 집계**:
    - 최초 마이그레이션에서 ① `ArtifactRepository`, ② `SceneDocument.artifactRefs` + `legacyImagePresentation` + ADR-021 `nai-blue-folder-migration-map`, ③ `nai-blue-library`(스택 항목은 폴더 색인으로 펼치되, 등록 폴더 밖 경로는 해당 파일의 실제 부모 폴더를 `external` 폴더로 등록), ④ 최근 생성 기록을 SQLite `images` + `image_scene_links`로 통합한다.
    - 마이그레이션 검증 완료 후, `SceneDocument.scenes[].artifactRefs`는 비워(`[]`) 씬 문서 비대화와 전체 JSON 재직렬화를 실제로 끝내고, 이후 새 생성 결과도 `SceneDocument`에 쓰지 않는다(마이그레이션 전 스냅샷과 `ArtifactRepository`·SQLite에 완전 보존). 앱 시작 시 전수 `resolveArtifactImages`(`scene-authority-runtime.ts:299-358`)와 기동 시 전수 `reconcileSceneArtifactLinks`를 제거한다.
    - MCP `agent-authoring.ts`의 `scene.resolve_many`와 `workspace.get_snapshot`은 씬별 N+1 왕복 없이 **단일 일괄 조회(`image_index_get_scene_artifact_summaries(sceneIds[])`) 1회**로 `state = 'active'`인 항목의 중복 제거(`COALESCE(artifact_id, image.id)`)된 `totalArtifactCount`/`resultCount`와 최신 100개(`created_at DESC, artifact_id DESC`) `artifactIds`를 조회한다(기존 `publicScene`은 요약 맵을 주입받는 순수 함수로 유지).
  - **백업·복원 및 색인 손상 복구**:
    - 백업 봉투 v3에 디스크 파일만으로 복구할 수 없는 주석 레코드(`nai-blue-image-annotations`: 휴대 폴더 참조 + `fileName`, `contentSha256`, `artifactId`, `createdAt`, `sceneIds[]`, `excluded`, `seen`, `favorite`, `productionRunId`, `productionJobKey`)를 경량 JSON으로 포함한다. 로컬 전체 DB 스냅샷은 `VACUUM INTO`(24.6ms)를 사용한다.
    - **1.5.1 구버전 백업 복원**: 복원 봉투에 `nai-blue-image-annotations`가 없으면 색인 마이그레이션 마커를 초기화하고 1회 재실행한다.
    - **SQLite 손상 시 복구**: `PRAGMA integrity_check` 실패 시 손상 DB를 `.corrupt.<timestamp>`로 격리 → 새 DB 생성 → 등록된 실제 디스크 폴더 재스캔 + 최신 `nai-blue-image-annotations`와 사이드카로 주석 복구(낡은 1.5.1 기록으로 이동 전 경로를 되살리지 않음).
  - **IPC·테스트 경계**: 프론트엔드는 `ImageIndexPort`만 호출한다(실앱은 1페이지 = 1 IPC, 웹 개발 서버·Vitest는 인메모리 구현). Rust SQLite·FTS5·저널·강제 종료 복구는 `cargo test`와 QA 실앱 CDP 테스트로 직접 검증한다.
  - **장점**: 실측 기준 프로세스 내 페이지 조회 25~35배, FTS5 검색 56~68배(`LIKE` 폴백도 30배), 백업 12.6배 빠르고, 3,000장 이상 확장 시에도 전수 스캔 대비 확연히 유리하며, 디스크 스캔(1.0ms)·썸네일·저널을 Rust에서 직접 결합할 수 있다.
  - **단점**: `rusqlite`(`bundled`, C SQLite 단일 amalgamation 파일 내장) 추가로 첫 컴파일 시간이 약 15~20초 늘어나고, 웹 전용 모드용 인메모리 구현을 함께 유지해야 한다.
- **나. IndexedDB 전용 색인**
  - **장점**: Rust 의존성을 추가하지 않는다.
  - **단점**: 3,000장 프롬프트 검색이 이미 66~79 ms(전수 스캔)로 100ms 한계에 가깝고, 디스크 스캔(Rust)과 색인 대조(JS) 사이에 대량 IPC 왕복이 발생한다.

---

### 2. 썸네일을 만드는 주체 및 전달 경로 (Rust vs WebView)

**현재 상황과 이유**
1,000장 이상이 들어 있는 폴더를 열거나 백그라운드로 썸네일을 채울 때, 생성 속도가 빠르면서 화면 조작을 방해하지 않고 Windows WebView2와 Android WebView 양쪽에서 안전하게 동작해야 한다.

- **가. Rust 네이티브 파이프라인 (`image` + `fast_image_resize` SIMD) + 기존 Tauri `assetProtocol` (`convertFileSrc`) 전달 (권장)**
  - **디코드·EXIF 회전·알파 처리 순서 및 메모리 가드**:
    1. `image::Limits`로 최대 해상도(`16,384 × 16,384`)와 디코드 메모리 상한(`256 MB`)을 강제하고 `25MP` 초과 이미지는 동시성 1로 직렬 디코딩한다.
    2. **Pass 2 스텔스 LSB 추출은 반드시 회전·프리멀티플라이·리사이즈 이전의 원본 픽셀 버퍼에서 수행**한다.
    3. **실투명 판정(알파 스텔스 충돌 방지)**: 실표본 50장 확인 결과 NovelAI/NAIS PNG는 알파 LSB 스텔스(`254`/`255`) 때문에 50/50 모두 RGBA(`color_type = 6`)다. 따라서 **`alpha <= 250`인 픽셀이 1개 이상 존재할 때만** 실제 투명 이미지(V5 `Transparent BG` 등)로 판정한다.
    4. **EXIF 회전 보정(Orientation 1~8)**: 리사이즈 전에 EXIF 방향(회전·좌우/상하 반전)을 적용해 브라우저 표시 방향·종횡비와 일치시킨다.
    5. **프리멀티플라이 알파 리사이즈 및 2단계 해상도 티어**: 실투명 이미지는 `fast_image_resize::MulDiv`로 알파를 프리멀티플라이한 뒤 SIMD `CatmullRom` 리사이즈 → 언프리멀티플라이 → **PNG** 인코딩해 투명 테두리 검은 번짐(halo)을 막는다. 불투명 이미지는 `Rgb8`로 변환해 SIMD 리사이즈 → **JPEG q=82** 인코딩한다.
    6. **2단계 해상도 티어(고해상도·2열 선명도)**: 기본 티어는 **`sm = 480px` 장변**(4열·8열·리스트·모바일, 150% HiDPI에서도 선명), 2열 보기 전환 시에는 화면의 12장만 온디맨드로 **`lg = 960px` 장변**을 생성한다(`P2` 백그라운드에서는 `960px`를 미리 생성하지 않음).
  - **중복 이미지 썸네일 동시 생성 경쟁 차단**: 동일 내용 해시(`thumb_key`, `tier`)에 대해 Rust 프로세스 내 **single-flight 중복 제거 맵**으로 동시 생성을 직렬화하고, 항상 임시 파일(`<key>_<tier>.tmp.<tid>.<seq>`)에 기록·flush한 뒤 최종 경로로 원자적 교체(`rename`)해 파일 손상을 원천 차단한다.
  - **수집 시점 파생(Derivative-first Ingestion)**: 앱이 새 이미지를 생성·저장할 때 메모리에 이미 있는 바이트와 메타데이터로 즉시 색인 등록 + `sm(480px)` 썸네일을 생성한다(재읽기·재디코드 0회).
  - **전달 경로 및 캐시 저장 위치 분리**:
    - 썸네일 캐시는 로밍 AppData와 SQLite DB(`app_data_dir()/index/`)에서 분리해 OS 캐시 디렉터리(**`app_cache_dir()/thumbs/<앞2글자>/<thumb_key>_<tier>.<jpg|png>`**, Windows `%LOCALAPPDATA%\<id>\cache\thumbs`, Android `cacheDir/thumbs`)에 저장한다.
    - 앱 시작 시 `app.asset_protocol_scope().allow_directory(&thumb_cache_dir, true)`를 등록하고, 기존 Tauri 2 공식 `assetProtocol` ([asset-url.ts](file:///E:/AI_Project_Library/projects/nais/NAI-Blue/src/platform/asset-url.ts) `convertFileSrc`)로 전달한다(LRU 재생성 시 `?v=<thumb_rev>` 쿼리로 캐시 무효화).
  - **Android 빌드 정합성**: `rusqlite(bundled)`는 Android NDK에서 널리 쓰이는 단일 `sqlite3.c` 파일인 반면, lossy WebP 인코더(`libwebp-sys`)는 별도 CMake/NDK 빌드 구성을 추가한다. 순수 Rust `image` + `fast_image_resize`로 JPEG/PNG 썸네일을 만들면 추가 C 라이브러리 없이 유지보수 부담이 줄어든다(크레이트 버전은 `Cargo.toml` 기존 정책대로 고정하고, 4단계 구현 시 Windows 빌드와 `aarch64-linux-android` 체크를 확인하며 실기 실행은 13단계에서 검증).
  - **장점**: 1,000장 실측 기준 WebView보다 **3.0배 빠르고(3.47초 vs 10.49초)**, JS 메인 스레드를 점유하지 않으며, Pass 2 스텔스 메타 추출과 디코드 버퍼를 공유할 수 있다.
  - **단점**: JPEG q=82가 WebP q=82보다 파일당 약 7 KB 더 크다(1,000장 22.5 MB vs 15.6 MB).
- **나. WebView (`createImageBitmap` + `OffscreenCanvas` Web Worker)**
  - **단점**: Rust보다 3.0배 느리고, 원본 바이트를 Rust↔WebView로 복사해야 하며, 4병렬 실행 중 이벤트 루프 지연이 최대 344.6 ms까지 튄다.

---

### 3. 썸네일 캐시의 수명 (캐시 키 · 원본 변경/삭제 정리 · 용량 상한)

**현재 상황과 이유**
이름 변경·폴더 이동마다 썸네일을 재생성하지 않으면서, 원본 수정·삭제와 캐시 용량 상한을 안전하게 관리해야 한다.

- **가. 내용 해시 키 + 지연 참조 정리(GC) + LRU 용량 상한 + `P2` 상한 가드 (권장)**
  - **캐시 키**: 파일 경로가 아니라 **파일 내용의 전체 SHA-256 앞 16바이트(32자리 hex)**를 `thumb_key`로 쓰고, 전체 64자리 해시는 `images.content_sha256`에 함께 저장한다.
    - 폴더 스캔 시 `(file_size, mtime_ms)`가 색인과 같으면 기존 `thumb_key`와 `meta_status`를 유지한다. 새 파일이거나 `(file_size, mtime_ms)`가 바뀐 파일만 `meta_status = 'pending'`으로 초기화하고 썸네일/메타 파이프라인에서 내용 해시를 계산해 `thumb_key`와 `thumb_rev`를 갱신한다.
  - **원본 변경·삭제 시 정리**: `state IN ('active', 'trashed')`인 줄에서 더 이상 참조되지 않는 `thumb_key`만 고아로 판정해 유휴 시·앱 종료 전 정리 패스에서 일괄 삭제한다(휴지통 보관 30일 동안은 썸네일 유지, 이동 도중 순간 고아 삭제 방지).
  - **용량 상한 (LRU) 및 스래싱 방지**:
    - 데스크톱 기본 **512 MB**(약 22,000장), 모바일(`s24-ultra`) 기본 **150 MB**(약 6,600장). 11단계 설정에서 상한 변경과 `캐시 비우기`를 제공한다.
    - 상한 초과 시 **현재 열린 페이지와 최근 1시간 접근분을 제외한** 오래된 항목부터 상한의 80%까지 삭제한다.
    - **LRU 쓰기 중복 제거**: 썸네일 접근 시각(`last_accessed_at`)은 매 페이지 조회마다 SQLite에 쓰지 않고, 인메모리 맵에서 **동일 `thumb_key`의 60초 이내 재접근을 무시(디바운스)**한 뒤 30초마다(또는 종료·LRU 정리 직전) 단일 배치 트랜잭션으로 합산 기록한다.
    - **대용량 폴더 스래싱 방지**: 캐시 사용량이 상한의 **90%**를 넘으면 `P2` 백그라운드 일괄 썸네일 생성을 자동 중지하고, 사용자가 실제 보는 `P0`와 인접 `P1`만 LRU 순환으로 생성한다(1만 장 폴더에서 모바일 150MB 상한을 두고 생성↔삭제를 무한 반복하는 문제 차단).
- **나. 파일 경로 기반 키 + 30일 경과 무조건 삭제**
  - **단점**: 이름 변경·이동 시 캐시가 무효화되고, 자주 안 여는 폴더가 30일마다 재생성된다.

---

### 4. 한 페이지의 장수를 정하는 규칙 (결정 14 · 결정 23, 핵심 확인 지점)

**현재 상황과 이유**
결정 14는 "가장 빠르게 썸네일을 만들 수 있는 범위"로 목록을 페이지로 나누고 스크롤을 최소로 유지하기로 했고, 결정 23은 그리드 열 수를 `2·4·8`열(기본 4열)로 전환하되 한 페이지에 여러 줄(초안 기준 6줄: `12·24·48`장)을 쌓고 열 수를 바꿀 때 보고 있던 이미지가 다른 페이지로 튀지 않게 하기로 했다.

측정 C 해석(데스크톱):
- **웜 캐시 페이지 전환(0단계 합격 기준 200ms 이내)**은 12장(25.0ms) ~ 96장(61.9ms) 모두 200ms 미만이다.
- **콜드 캐시(썸네일 미생성 상태) p50 합산(Rust 4스레드 생성 + 렌더)**은 12장 **80.1ms**, 24장 **98.7ms**, 48장 **184.5ms**까지 200ms 이내이고, 64장(**226.6ms**, max 266.9ms)부터 200ms를 초과한다(참고: 48장의 max 합산은 208.7ms).

- **가. 열 수 연동 6줄 규칙 (`cols × 6`: 2열 `12장`, 4열 `24장`, 8열 `48장`, 리스트 `24장`) + 고유 ID 기반 앵커 페이지 유지 (권장)**
  - **근거**: ① 초안(`바탕/상태.js`)과 결정 23의 6줄 밀도 기준과 일치해 2열에서 12줄씩 길게 스크롤하거나 8열에서 3줄만 차서 화면이 비는 문제를 막는다. ② 웜 캐시 전환은 25~46ms로 200ms 기준 대비 4~8배 여유가 있고, 콜드 캐시 p50 합산도 48장(184.5ms)까지 200ms 구간에 들어온다.
  - **고유 `anchorImageId` 기반 페이지 유지 규칙(열 수·보기 전환 공통)**:
    1. 전환 직전 앵커 이미지 ID 결정 우선순위: ① 현재 포커스된 단일 항목 ID → ② 다중 선택 중 마지막 활성(포커스) 항목 ID → ③ **현재 스크롤 뷰포트 상단에 보이는 첫 번째 항목 ID** (5단계 UI가 스크롤/교차 관측으로 전달 — 8열 아래쪽을 스크롤해 보고 있을 때도 그 이미지를 놓치지 않음) → ④ 현재 페이지 첫 항목 ID.
    2. 전환 시 SQLite에 현재 필터·정렬 기준 **`getItemRank(query, anchorImageId)`**를 조회해 `nextPage = Math.floor(rank / newPageSize) + 1`로 이동한다(그사이 새 이미지가 맨 앞에 추가돼도 앵커가 밀리지 않는다). 모든 정렬 기준과 `getItemRank`는 **동일한 결정적 타이브레이커(`id DESC` 또는 `id ASC`)**를 마지막 정렬 키로 공유해 동률(`created_at`·`seed`·`model`·`file_name_norm` 동일) 시 순위가 어긋나지 않는다.
    3. 그리드 ↔ 리스트 전환에도 동일한 `anchorImageId` 규칙을 적용한다.
  - **모바일(`s24-ultra`) 잠정 규칙**: 모바일 좁은 화면(13단계)은 `2열 12장 / 4열 24장` 상한을 잠정 적용하고(8열은 모바일에서 미제공 또는 13단계 실측 후 결정), 13단계에서 실기 측정 후 확정한다.
- **나. 열 수와 무관하게 고정 `24장` (`2·4·8` 공배수)**
  - **장점**: 열 수를 바꿔도 페이지 번호가 불변이고 웜 25ms / 콜드 ~99ms로 가장 빠르다.
  - **단점**: 2열에서 12줄로 세로 스크롤이 길어지고, 8열에서 3줄만 차서 화면 하단이 비어 보인다.
- **다. 열 수와 무관하게 고정 `48장`**
  - **단점**: 2열 24줄·4열 12줄로 세로 스크롤이 과도해지고 모바일 콜드 캐시 부담이 커진다.

---

### 5. 썸네일을 만드는 순서와 백그라운드 생성의 UI 무간섭 규칙

**현재 상황과 이유**
빠르게 페이지를 넘길 때 현재 페이지가 뒤처진 백그라운드 작업 때문에 기다리면 안 되며, 백그라운드 1,000장 생성 중에도 페이지 조회가 100ms 이내로 유지되어야 한다.

- **가. 3단계 선점 우선순위 큐 + 코어 하한·상한 워커 풀 + 배치 DB/UI 갱신 (권장)**
  - **`P0` (즉시 선점)**: 현재 페이지 미생성 썸네일. 페이지 전환 시 이전 페이지의 미착수 `P0`는 즉시 취소·`P2`로 강등하고 새 페이지 `P0`를 맨 앞에 넣는다.
  - **`P1` (인접 선행)**: `page + 1` → `page - 1` (`P0`가 비었을 때만 실행).
  - **`P2` (백그라운드)**: 현재 폴더 나머지(`P0`·`P1`이 비어 있고 캐시 사용량이 90% 미만일 때만 실행).
  - **자원 격리**:
    - 동시성: 데스크톱 `P0/P1` 최대 `min(4, max(2, cores / 2))`, `P2` 백그라운드 **`max(1, min(2, cores / 4))`**(4코어 이하에서도 0이 되지 않게 하한 1 보장) + Windows `THREAD_PRIORITY_BELOW_NORMAL`. 모바일 `P0` 2스레드 / `P2` 1스레드(백그라운드 전환 시 `P2` 일시정지).
    - SQLite 갱신은 **25장 또는 150ms 단위 배치 커밋**(WAL 모드, 동시 조회 p50 0.12ms / max 0.64ms), 프론트엔드 알림도 **200ms 쓰로틀 배치 이벤트**로 합산한다.
- **나. FIFO 일괄 생성**
  - **단점**: 뒤 페이지로 점프했을 때 앞 페이지 작업이 끝날 때까지 썸네일이 비어 보인다.

---

### 6. 메타데이터를 아직 읽지 못한 이미지의 처리, 스캔 범위, `created_at` 기준

**현재 상황과 이유**
폴더 진입 시 Rust `read_dir`+`stat`(3,000파일 1.0ms) + 배치 적재(65ms)로 목록을 먼저 띄우고 메타데이터를 백그라운드로 채운다. 파싱 도중 정렬·검색 결과가 흔들리거나 페이지를 넘길 때 항목이 중복·누락되면 안 된다.

- **스캔 범위와 안전 규칙**:
  - **단일 폴더 비재귀 스캔**(선택한 폴더의 직계 파일만 대상 — 하위 폴더는 ADR-021 #7에 따라 별도 폴더 노드).
  - 대상 확장자: `.png`, `.webp`, `.jpg`, `.jpeg` (대소문자 비구분). `.naiblue.tmp.*`, `.naiblue.swap.*`, `.naiblue.json`, 심링크·정션은 제외.
  - **접근 불가 vs 빈 폴더 구분**: 폴더 자체가 `NotFound`/`PermissionDenied`/볼륨 분리 상태면 오류만 반환하고 **기존 색인 줄을 절대 건드리지 않는다**. 미완료 `file_op_journal`이 걸린 폴더는 스캔을 건너뛴다.
  - **사라진 파일의 안전한 소프트 삭제 및 재결합**: 정상 스캔에서 사라진 파일은 즉시 `DELETE`하지 않고 `state = 'missing'`(`missing_since` 기록)으로 전환해 화면 목록·페이지·MCP 집계에서는 즉시 제외하되, 탐색기 이동 등으로 같은 `(file_size, content_sha256)` 또는 사이드카 `image_id`가 새 경로에 나타나면 기존 `id`와 사용자 주석(`sceneIds`·`excluded`·`seen`·`favorite`·`artifact_id`)을 그대로 재결합한다. 30일 경과 `missing` 줄만 물리 정리한다.
  - **쓰는 중인 파일 보호**: 파싱 실패 시 즉시 `error`로 고착시키지 않고 1초 뒤 1회 재시도하며, 이후 `(file_size, mtime_ms)`가 바뀌면 `meta_status = 'pending'`으로 초기화한다.
- **`created_at` 결정 우선순위**: ① 앱 생성/산출물 기록 시각(`ArtifactRecord.createdAt` 또는 메타 `Generation time`) → ② 파일 생성 시각(`birthtime`) → ③ 파일 수정 시각(`mtime_ms`). 크로스 볼륨 이동·재스캔 후에도 원래 시각을 보존한다.
- **2단계 메타데이터 파이프라인**:
  - **Pass 1 (컨테이너 헤더 전용 스캔)**: PNG `tEXt`/`iTXt`/`zTXt`(IDAT 스킵), WebP EXIF/XMP, JPEG EXIF/`COM`/XMP, `.naiblue.json` 사이드카를 픽셀 디코딩 없이 읽는다(장당 `< 0.3ms`).
  - **Pass 2 (스텔스 LSB 폴백 — 알파·RGB)**: Pass 1에서 메타가 없고 PNG인 파일만 `meta_status = 'pending_stealth'`로 표시해 썸네일 생성 시점의 단일 디코드 버퍼로 스텔스 추출 + 리사이즈를 동시 수행한다(비NovelAI PNG 폴더에서도 Pass 1 완료만으로 1차 확정되어 분 단위 대기를 피함).

- **가. 세션 워터마크 스냅샷 고정 + 상단 진행 배지 + Pass 1 완료 시 1회 자동 갱신 (권장)**
  - **기본 정렬(생성 시각·파일명)**: 파일 시스템 stat만으로 즉시 확정되어 대기 없이 정상 표시된다.
  - **메타 의존 정렬(`seed`·`model`)과 프롬프트 검색**:
    - 조회 세션이 시작될 때 `snapshotWatermark`(현재까지 `meta_updated_at` 최대값)을 고정한다. 페이지 전환 시 **`meta_updated_at <= snapshotWatermark`인 항목만 정렬 키를 사용**하고 그 이후 파싱된 항목은 현재 세션 동안 계속 `NULLS LAST`(검색에서는 임시 제외 + `"미스캔 N건"` 표시)로 유지해 **페이지를 넘겨도 항목이 중간에 끼어들어 중복·누락되지 않는다**.
    - 폴더 상단에 `"메타데이터 읽는 중 (1,240 / 3,000) · [지금 새로고침]"` 진행 상태를 표시하고, **Pass 1이 전부 끝나면 1회만 자동 갱신**(워터마크 갱신)한다. Pass 2(스텔스)에서 메타가 추가 발견된 경우 상단 `"새 메타 N건 반영 [새로고침]"` 알림으로 사용자가 원할 때 반영한다.
- **나. 백그라운드 파싱 중 주기적(1초마다) 자동 재정렬**
  - **단점**: 카드가 계속 움직여 오클릭과 페이지 경계 중복·누락이 발생한다.

---

### 7. 파일·폴더·휴지통 명령의 보안 경계와 크래시 복구 (2-저장소 일관성)

**현재 상황과 이유**
4단계에서는 ① 단건·템플릿 일괄 파일 이름 변경, ② 이미지의 폴더 간 이동, ③ 폴더 이름 변경·이동, ④ 휴지통 이동·복원을 구현한다. 특히 폴더 이름 변경·이동은 **Rust SQLite(`images`, `file_op_journal`)**와 **JS IndexedDB(`GenerationFolderV2` CAS + `authorize_native_directory` 스코프 승인)** 두 저장소에 걸쳐 있으므로, 2-저장소 간 크래시 복구 순서와 보안(경로 탈출·심링크·덮어쓰기 차단)을 명시적으로 설계해야 한다.

- **가. ID 기반 입력 검증 + No-Replace 2단계 이동 + SQLite Write-Ahead Journal + 2-저장소 상태 머신 (권장)**
  - **보안 및 입력 경계**:
    - Rust 파일·폴더 명령은 임의의 `srcPath`/`dstPath` 문자열을 받지 않고 **`imageId[]`, `folderId`, 새 파일명(경로 구분자 금지), 등록된 `targetFolderId`**만 받는다.
    - 모든 실제 경로는 `canonicalize()` 후 **승인된 루트(`authorized_roots`: 기본 출력 루트, `NAI_Blue_Library`, 사용자가 `authorize_native_directory`로 등록한 폴더)** 내부인지 검증하고, 대상 및 상위 경로에 `fs::symlink_metadata`로 심링크·정션·리파스 포인트가 있으면 거부한다.
    - Android는 ADR-021 #8에 따라 앱 전용 `AppData` 하위 POSIX 경로만 사용하므로 동일한 `read_dir`/`hard_link`/`rename` 로직이 성립한다.
  - **폴더 점유 가드 (`apply-folder-changes.ts`) 갱신 규칙**:
    - **진행 중/예약된 대기열 출력**이 걸린 폴더 또는 **`unknown` 점유**: 이동·삭제 모두 계속 차단(fail-closed).
    - **완료된 결과물만 있는 폴더의 이름 변경·이동**: 아래 `relocateFolder` 저널 명령을 통해 허용(기존 `occupied` 차단 해제).
    - **폴더 삭제**: 결과물이 있는 폴더는 임의 삭제 차단(휴지통 이동 또는 명시적 비우기 필요).
  - **1단계 — 사전 계획 및 잠금 (`status = 'planned'`, `PRAGMA synchronous = FULL`)**:
    - Rust `ActiveFolderLocks`로 원본·대상 폴더의 스캔·생성 저장·다른 파일 명령을 잠근다.
    - 실존, 승인 루트, 심링크 부재, Windows 대소문자 비구분 충돌, OS 금지 문자·예약어·경로 길이(220자), 쓰기 권한, 크로스 드라이브 여부를 전수 검사한다.
    - **연쇄(`A→B, B→C`)·맞바꿈(`A↔B`)·Windows 대소문자 전용 변경(`A.png→a.png`)**이 감지되면 자동으로 **2단계 임시 이름 경유(`.naiblue.swap.<opId>.<seq>`)** 계획을 생성한다.
    - 전체 계획(원본+사이드카 쌍, 폴더 이동 시 색인 외 일반 파일·하위 폴더 포함)을 `file_op_journal`에 `planned`로 기록하고 디스크에 동기화(`FULL`)한다.
  - **2단계 — 디스크 실행 (`status = 'executing'`, exFAT 호환 No-Replace 이동)**:
    - **Windows 동일 볼륨(NTFS · ReFS · exFAT · FAT32 모두 지원)**: `std::fs::hard_link`는 exFAT/FAT32에서 `ERROR_INVALID_FUNCTION`/`ERROR_NOT_SUPPORTED`로 실패하므로, Windows에서는 파일·폴더 모두 **`MoveFileExW(src, dst, 0)`** (`MOVEFILE_REPLACE_EXISTING` 미설정)를 사용한다. 대상이 이미 존재하면 OS 수준에서 `ERROR_ALREADY_EXISTS`로 덮어쓰기를 차단하고, 다른 볼륨이면 `ERROR_NOT_SAME_DEVICE`를 반환한다.
    - **비Windows(POSIX/Android) 동일 볼륨**: 파일은 `hard_link(&src, &dst)` → `remove_file(&src)`(미지원 파일시스템 시 `OpenOptions::create_new(true)` 안전 복사+검증 폴백), 폴더는 대상 비존재 확인 후 이동한다.
    - **크로스 볼륨**: `OpenOptions::create_new(true)`로 `.naiblue.tmp.<opId>` 생성 → 복사 + SHA-256 검증 → Windows `MoveFileExW(tmp, dst, 0)` / POSIX `hard_link`로 최종 확정 → 원본 삭제.
    - **등록된 하위 폴더를 품은 부모 폴더 이동 시 연쇄 경로 갱신**: 부모 폴더 `P`를 이름 변경·이동할 때, `P` 아래에 등록된 모든 자손 폴더 `C1, C2, ...`의 `folder_id`를 함께 `ActiveFolderLocks`로 잠그고 점유 검사를 수행한다. `committing_sqlite`에서 `P`와 모든 자손 폴더 소속 이미지의 `file_path`·`path_key`·`sidecar_path` 접두어를 단일 트랜잭션으로 일괄 치환하고, `pending_folder_sync`에서 `GenerationFolderV2`의 `P` 및 모든 자손 폴더 경로를 연쇄 갱신한 뒤 새 루트에 `authorize_native_directory`를 재승인한다.
    - 항목 완료마다 저널에 `itemState = 'moved'`를 기록한다. 중간 오류 시 이미 `moved`된 항목을 **역순으로 원위치**하고 임시 파일을 제거한 뒤 `rolled_back`으로 마감한다.
  - **3단계 — 2-저장소 순차 커밋 (`committing_sqlite` → `pending_folder_sync` → `committed`)**:
    - **SQLite 단일 트랜잭션**: 모든 디스크 이동이 100% 끝난 뒤 `images`(경로·`folder_id`·`file_name`·`sidecar_path` 또는 휴지통 `state = 'trashed'`) 갱신과 저널 상태 전환을 **하나의 SQLite 트랜잭션**으로 커밋한다.
      - 파일 이름 변경·파일 이동·휴지통 이동처럼 폴더 문서 변경이 없으면 여기서 바로 **`committed`**로 완결된다.
      - 폴더 이름 변경·이동이면 저널을 **`pending_folder_sync`**로 기록한다(디스크+SQLite 완료, JS 폴더 문서 반영 대기).
    - **JS `GenerationFolderV2` 멱등 패치 (`pending_folder_sync` → `committed`)**:
      - JS 복구/실행기가 `authorize_native_directory(newPath)`로 새 폴더 스코프를 승인하고 `GenerationFolderV2`에 멱등 경로 패치를 CAS 커밋한다(`REVISION_CONFLICT` 시 최신 문서를 다시 읽어 최대 3회 자동 재시도). 성공하면 Rust 저널을 `committed`로 닫고 `ActiveFolderLocks`를 해제한다.
  - **4단계 — 강제 종료 후 재시작 자동 복구**:
    - 앱 시작 시 스캔·생성 저장을 열기 전에 복구기가 `file_op_journal` 미완료 행을 처리한다:
      - `planned` / `executing`: 디스크 이동 미완료 → 실제 파일 존재(`src`/`dst`) 대조 후 **역순 롤백** → `rolled_back`. (원 볼륨 분리나 제3 파일 충돌로 자동 롤백이 불가능하면 무한 재시도를 막기 위해 **`needs_user_resolution`** 상태로 마감하고 상세 진단을 보관한다.)
      - `committing_sqlite`: 디스크 이동 100% 완료 → SQLite `images` 갱신을 **roll-forward**해 `pending_folder_sync` 또는 `committed`로 전진.
      - `pending_folder_sync`: 해당 폴더 잠금을 유지한 채 JS 시작 복구기가 `authorize_native_directory` + `GenerationFolderV2` 멱등 CAS 패치를 **roll-forward**하고 `committed`로 마감한 뒤 잠금을 해제한다.
  - **휴지통 이동·복원 UX·30일 만료**:
    - 삭제는 `file_op_journal`(종류 `'trash'`)으로 파일을 앱 휴지통 폴더로 이동 → SQLite `state = 'trashed', trashed_at = now, original_file_path = src` 커밋 → `nai-blue-trash` 기록 순으로 진행한다.
    - **복원 UX 엣지 케이스 처리**: ① 원래 폴더가 삭제·이동된 경우 승인 루트 내부면 폴더를 재생성하고, 복구 불가 경로면 기본 출력 폴더로 복원(`fallbackRestoredToDefault: true` 및 최종 경로 반환). ② 원래 자리에 같은 이름 파일이 이미 있으면 덮어쓰지 않고 `-restored`, `-restored-2` 접미사로 충돌을 자동 해소(`renamedOnRestore: true` 및 새 파일명 반환). ③ 복원 성공 시 기존 `image.id`·`image_scene_links`·`thumb_cache`가 그대로 살아난다.
    - 30일 만료 시 휴지통 파일 삭제 + SQLite `DELETE` + 고아 썸네일 GC를 함께 수행한다.
- **나. 저널 없이 순차 `rename` 후 실패 시 오류만 표시**
  - **단점**: 중간 실패·강제 종료 시 파일·사이드카·색인·폴더 문서가 영구 불일치한다.

---

## 4단계 메타데이터 파서 경계, 확장 형식, 테스트 전략

- **단일 파서 경계와 패리티 검증**:
  - 색인·스캔 파이프라인용 고속 메타 추출(Pass 1/Pass 2)은 **Rust `src-tauri/src/image_meta.rs`**가 담당한다(디스크 I/O·디코드 버퍼 공유·IPC 비용 제거).
  - **Rust/TS 공용 골든 픽스쳐**: `tests/fixtures/metadata-golden/`에 실제 바이너리(PNG `tEXt`/`iTXt`/`zTXt`, 알파 스텔스 `254/255`, RGB 스텔스, 투명 PNG `alpha <= 250`, WebP EXIF, JPEG EXIF/`COM`/XMP, NAIS3, NAIA 2.0/ComfyUI, 손상·비NovelAI 파일)와 기대 출력 JSON을 함께 두고 **`cargo test`와 `vitest`가 완전히 동일한 픽스쳐 파일을 읽어 파싱 패리티를 검증**한다.
  - 0단계 실표본(3,120장) 100% 통과율 회귀 0건은 4단계 구현 완료 시 `scripts/qa/classify-sample-images.mjs` + Rust 배치 파서 대조로 실증한다.

| 항목 | 추가 구현 내용 | 검증 방법 |
|---|---|---|
| PNG `zTXt` | zlib 압축 텍스트 청크(`Comment`, `parameters`, `Description` 등) inflate 디코딩 | Rust `cargo test` + TS `vitest` 합성 PNG |
| RGB 스텔스 | 알파(`stealth_pnginfo`/`stealth_pngcomp`) + RGB 채널 LSB(`stealth_rgbinfo`/`stealth_rgbcomp`, 열 우선, MSB-first, 32비트 길이 + 원문/gzip JSON) | Rust + TS 합성 PNG (알파 254/255 JPEG 분류 함께 검증) |
| JPEG 메타데이터 | APP1 EXIF(`UserComment`, `ImageDescription`, `XPComment`), `COM`, APP1 XMP에서 NovelAI / A1111 / NAIA 메타 추출 | Rust + TS 합성 JPEG |
| NAIS3 | `tEXt:nais3-params`(Base64 UTF-8 JSON, 원문 폴백) 및 레거시 `nais2-params`의 `promptParts`·생성 설정 전체 추출 | Rust + TS 합성 PNG (0단계 레포 조사 규격) |
| NAIA 2.0 / ComfyUI | `naia_generation_params`, `naia_prompt_context`, `naia_api_metadata`, `prompt`/`workflow`/`workflow_api` 및 WebP/JPEG EXIF 접두 JSON | Rust + TS 합성 PNG/WebP/JPEG (0단계 레포 조사 규격) |
| 새 모델 변환기 | `NAIMetadata` → ADR-021 `WorkbenchScene` / `PromptPresetRecord` / `WorkbenchCharacterRecord` 순수 변환기 (**캐릭터 `use_coords` 및 좌표, i2i 원본·Strength·Noise, 캐릭터 레퍼런스/Vibe 정보** 포함) | `vitest` 단위 테스트 |
| 강제 종료·성능 검증 | 실제 자식 프로세스 `kill()` 후 재기동 저널 복구 테스트(`cargo test`), 100장 vs 3,000장 시작 시간·`convertFileSrc` 웜 페이지 전환·동시 썸네일 중 조회 벤치마크(`NAI-Blue-QA.exe` CDP), 미사용 `src/lib/virtualization/fixed-range.ts` 제거 | `cargo test`, `vitest`, QA 실앱 CDP, `test:agent-mcp`, `test:architecture` |

---

## 사용자 확인이 필요한 사항

아래 7개 결정 중 특히 **4번(한 페이지의 장수를 정하는 규칙)**과 전체 권장안 채택 여부를 확인받은 뒤 4단계 구현에 착수한다.

1. **색인 저장소·계약 경계**: Rust SQLite (`rusqlite` bundled, WAL + FTS5 + `LIKE` 폴백) + `ImageIndexPort`, `ArtifactRepository` 불변 탄생 기록 유지·SQLite 현재 경로 권위, `SceneDocument.artifactRefs` 분리 + MCP 단일 일괄 집계 (권장) vs IndexedDB 전용
2. **썸네일 주체·전달**: Rust 네이티브(`image` + `fast_image_resize`, 320px JPEG q=82 + `alpha <= 250` PNG) + 기존 Tauri `assetProtocol` (`convertFileSrc`) 재사용 (권장) vs WebView `OffscreenCanvas`
3. **썸네일 캐시 수명**: 내용 SHA-256 키 + 유휴 고아 정리(`active`/`trashed` 보호) + LRU 상한(데스크톱 512 MB / 모바일 150 MB, 90% 도달 시 `P2` 자동 중지) (권장)
4. **한 페이지의 장수 규칙**:
   - **가. 열 수 연동 6줄 규칙(`2열 12장 / 4열 24장 / 8열 48장`, 리스트 `24장`, 모바일 잠정 `2열 12장 / 4열 24장`) + 고유 `anchorImageId` 기반 페이지 유지 (권장)**
   - 나. 열 수 무관 고정 `24장`
   - 다. 열 수 무관 고정 `48장`
5. **썸네일 우선순위**: `P0(현재 페이지 선점) → P1(인접 페이지) → P2(백그라운드, 코어 하한 1·상한 2)` + 배치 DB/UI 갱신 (권장)
6. **미파싱 메타데이터 및 스캔**: 단일 폴더 비재귀 스캔, 사라진 파일 소프트 삭제(`missing`) 후 해시·사이드카 재결합, Pass 1 헤더 즉시 + Pass 2 스텔스 단일 디코드, 메타 의존 정렬·검색은 워터마크 스냅샷 고정 + Pass 1 완료 시 1회 자동 갱신 (권장)
7. **파일·폴더·휴지통 명령 복구**: ID 기반 입력 + 승인 루트·심링크 차단 + `hard_link` no-replace 2단계 이동 + SQLite `file_op_journal` 2-저장소 상태 머신(`planned` → `executing` → `committing_sqlite` → `pending_folder_sync` → `committed`, 복구 불가 시 `needs_user_resolution`) (권장)
