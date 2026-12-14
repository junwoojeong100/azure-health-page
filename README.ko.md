# Azure Status

[English](README.md) | 한국어

[status.claude.com](https://status.claude.com/) 스타일의 Microsoft Azure 상태 페이지입니다. Azure가 공개하는 상태 데이터를 바탕으로 만들었습니다.
Atlassian Statuspage와 같은 레이아웃과 동작(타임라인이 있는 인시던트 배너, 90일 가동률 막대와 호버 툴팁이 있는 펼칠 수 있는 서비스 그룹,
지난 인시던트, 인시던트 이력, 가동률 이력, 피드)을 Azure 브랜딩으로 제공합니다.

![라이브 데이터](docs/screenshots/status-live.png)

> 비공식 프로젝트이며 Microsoft와 관련이 없습니다. 공식 페이지는
> [azure.status.microsoft](https://azure.status.microsoft/)입니다.

**라이브:** https://ca-web-24o3p67osi2hg.lemonflower-e9d14ce9.koreacentral.azurecontainerapps.io (Azure Container Apps, 항상 실행)

## 빠른 시작

```bash
npm install
npm start            # http://localhost:3000  (실제 Azure 데이터)
npm run demo         # http://localhost:3001  (가상 인시던트, 네트워크 불필요)
npm test
```

Node.js 20 이상이 필요합니다. 처음 시작하면 전체 인시던트 아카이브를 백그라운드에서 태깅하는 데 약 40초가 걸립니다.
페이지는 몇 초 뒤부터 사용할 수 있고 데이터가 들어오는 대로 채워집니다. 상태는 `data/state.json`에 캐시되므로 재시작은 즉시 끝납니다.
GitHub Actions 워크플로(`.github/workflows/ci.yml`)가 Node 20·22에서 테스트를 실행하고, 컨테이너 이미지를 빌드해 데모 모드로
기동해 보며, Bicep이 컴파일되는지 확인합니다.

실제 Azure 인시던트는 드물기 때문에, `npm run demo`가 모든 UI 상태(진행 중 인시던트, 영향도 색상, 그룹 툴팁,
사후 검토(PIR) 페이지)를 가장 빠르게 확인하는 방법입니다.

![인시던트가 있는 데모](docs/screenshots/status-demo-incidents.png)

## 제공하는 페이지

| 페이지 | 내용 |
| --- | --- |
| `/` | 전체 상태, 타임라인이 있는 진행 중 인시던트 배너, Azure 카테고리별 서비스와 90일 막대, 가동률(%), 리전·텍스트 필터, 최근 15일 인시던트(Past Incidents) |
| `/incidents/:id` | 인시던트 하나: 타임라인 또는 전체 사후 검토(PIR: 무슨 일이 있었는지, 원인, 대응, 재발 방지), 영향받은 서비스와 리전 |
| `/history` | 월별 전체 인시던트, 검색(제목, 서비스, 리전, 추적 ID) |
| `/uptime` | 서비스 그룹·서비스별 월간 가동률(연도 선택), 리전 필터 |
| `/history.rss`, `/history.atom` | 인시던트 피드 |
| `/api/v2/status.json`, `summary.json`, `incidents.json` | Atlassian Statuspage 호환 JSON |
| `/api/summary`, `/api/incidents`, `/api/incidents/:id`, `/api/uptime` | UI가 사용하는 JSON |
| `/healthz` | 라이브니스·레디니스 |

## 데이터 출처

모두 공개 데이터이며 서버에서 가져옵니다(브라우저는 Azure와 직접 통신하지 않습니다).

| 출처 | 용도 | 갱신 |
| --- | --- | --- |
| `azure.status.microsoft/en-us/status/` (약 7 MB의 제품 × 리전 표) | 모든 리전 모든 서비스의 현재 상태와 표 위에 게시되는 진행 중 이벤트(제목, 추적 ID, 심각도, 본문) | 5분 |
| `rssfeed.azure.status.microsoft/en-us/status/feed/` | 진행 중 이벤트에 대한 공식 게시물과 Azure가 표시한 영향 제품·리전 | 1분 |
| `azure.status.microsoft/en-us/status/history/`와 히스토리 API | 사후 검토(PIR)와 Azure가 각 PIR에 분류한 제품·리전 | 6시간 |

### 막대, 가동률, 심각도 계산 방식

Azure는 서비스별 가동률을 공개하지 않고, 상태 페이지는 *광범위한* 인시던트만 다룹니다. 따라서 아래 값은 SLA 측정이 아니라
재구성한 값입니다.

- **장애 구간**은 두 곳에서 나옵니다. 하나는 각 PIR(첫 문장에서 시작/종료 시각을 파싱합니다. 예:
  "Between 20:30 UTC on 30 September and 02:15 UTC on 1 October")이고, 다른 하나는 상태 페이지 자체입니다. 폴링할 때마다
  *Good*이 아닌 서비스/리전 셀을 기록하므로, PIR이 나오기 전에도 인시던트가 막대에 나타나고, PIR이 해당 구간을 다루게 되면
  그 PIR로 합쳐집니다.
- **PIR의 심각도**(`src/azure/pir.js`의 `classifyImpact`, 조정하기 쉽습니다): 리전 3개 이상이거나 장애 표현이 있는 글로벌
  서비스 → *major*, 리전 1~2개 → *partial*, 지연/스로틀링 표현만 있는 리전 1개 → *degraded*. 실시간 상태 셀은
  Critical → major, Warning → partial, Information → information으로 매핑합니다.
- 기간 내 **가동률**은 `100 − (major 분 + 0.3 × partial 분) / 전체 분`이며, Statuspage 문서의 가중치와 같습니다. 겹치는 장애는
  가장 심한 심각도로 한 번만 계산하고, 그룹은 소속 서비스 중 하나라도 영향받은 분을 영향받은 시간으로 셉니다.
- **막대 색**은 그날 가장 심한 심각도를 따르고 지속 시간이 길수록 진해집니다. 날짜는 UTC 기준입니다.

## 업데이트 주기

서버가 백그라운드에서 Azure를 폴링하고, 브라우저는 다시 서버를 폴링합니다.

| 구간 | 주기 |
| --- | --- |
| 서버 → Azure 상태 페이지 (모든 서비스·리전의 현재 상태, 진행 중 이벤트) | 5분 |
| 서버 → Azure RSS 피드 (진행 중 이벤트의 공식 게시물) | 1분 |
| 서버 → Azure 인시던트 히스토리 (사후 검토, PIR) | 6시간 |
| 브라우저 → 서버, 메인 페이지 | 60초 (서버가 워밍업 중이면 5초) |

따라서 Azure 상태 페이지의 변화는 약 6분 안에(서버 5분 + 브라우저 60초), RSS 게시물은 약 2분 안에 화면에 반영됩니다.
히스토리·가동률·인시던트 상세 페이지는 열 때 한 번 불러옵니다. 상태 페이지 데이터가 15분(주기의 3배) 동안 갱신되지 않으면
메인 페이지에 "hasn't refreshed" 안내가 표시되고 마지막으로 알려진 상태를 계속 보여 줍니다. 서버 주기는
`STATUS_REFRESH_MS`, `RSS_REFRESH_MS`, `HISTORY_REFRESH_MS`로 바꿀 수 있습니다([설정](#설정) 참고).
Container Apps에서는 `infra/main.bicep`의 컨테이너 `env`에 추가합니다.

서버는 API 응답(JSON, ETag, gzip)을 5초에 한 번만 만들어 모든 방문자에게 공유하므로, 장애 중에 방문자가 몰려도 비용은 방문자
한 명일 때와 비슷합니다. 위의 지연에는 최대 5초가 더해질 뿐입니다.

## 'Past Incidents'가 비어 있을 수 있는 이유

메인 페이지는 최근 15일을 하루씩 나누어 보여 주고, 인시던트가 없는 날에는 "No incidents reported"라고 표시합니다.
목록이 비어 있는 것은 로딩 문제가 아니라 정상입니다. Azure는 *광범위한* 인시던트만 공개하고, 그런 일은 드뭅니다.
예를 들어 2026-11-25에 Azure 공식 히스토리에는 2021년 11월 이후 사후 검토(PIR)가 79건 있었고 가장 최근 건은
2026년 9월 30일이었으며, 상태 페이지는 *All Systems Operational*이었습니다.

나중에 다음 두 경로로 저절로 채워집니다.

1. **실시간 관측.** 상태를 폴링할 때마다 *Good*이 아닌 서비스/리전 셀을 기록합니다. 서버가 실행 중일 때 Azure 상태 페이지에
   이상이 나타나면 바로 배너와 막대에 반영되고, 해결되면 Past Incidents로 옮겨집니다. 서버가 마지막으로 (재)시작된 이후의
   기간만 해당합니다.
2. **사후 검토(PIR).** Azure는 보통 사고 후 며칠에서 2주 뒤에 PIR을 게시합니다. 히스토리 폴링(6시간마다)이 이를 가져와
   인시던트 시작 날짜에 배치하므로, 그 시점에 페이지가 지켜보고 있지 않았더라도 나타납니다. PIR은 같은 인시던트의 공식
   게시물을 대체합니다. PIR의 ID가 상태 페이지가 이벤트에 표시한 Tracking ID와 같기 때문입니다.

지난 인시던트는 항상 `/history`에서 볼 수 있습니다(위 예시에서는 79건 전부). 인시던트가 있을 때 메인 페이지가 어떻게
보이는지는 `npm run demo`로 확인할 수 있습니다.

## 설정

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `3000` | |
| `HOST` | `127.0.0.1` | 컨테이너에서는 `0.0.0.0` 사용 |
| `PUBLIC_URL` | `Host` 헤더 | 피드와 호환 API에서 쓰는 기준 URL |
| `DATA_DIR` | `data` | `state.json` 캐시 위치 |
| `STATUS_REFRESH_MS` / `RSS_REFRESH_MS` / `HISTORY_REFRESH_MS` | 300000 / 60000 / 21600000 | 서버가 Azure를 폴링하는 주기(ms), [업데이트 주기](#업데이트-주기) 참고 |
| `DEMO` | 미설정 | `1`이면 가상 데이터셋 제공 |

## Azure Container Apps에 배포

`azure.yaml`, `Dockerfile`, `infra/`([Azure Verified Modules](https://azure.github.io/Azure-Verified-Modules/)로 만든 Bicep)로
[Azure Developer CLI](https://learn.microsoft.com/azure/developer/azure-developer-cli/)를 사용해 배포합니다. 로컬 Docker는
필요 없습니다. 이미지는 Azure Container Registry에서 빌드합니다.

```bash
azd auth login
azd env new azure-health-page --location koreacentral
azd up
azd show        # 엔드포인트 출력
```

| 리소스 | 설명 |
| --- | --- |
| Container App | 0.25 vCPU / 0.5 GiB, **항상 실행: 리플리카 min = max = 1**(콜드 스타트 없음), HTTPS 전용 인그레스, `/healthz` HTTP 프로브 |
| Container Apps 환경 | Consumption 워크로드 프로필. 콘솔·시스템 로그는 진단 설정을 통해 Log Analytics로 전송([로그](#로그) 참고) |
| Container Registry (Basic) | 사용자 할당 관리 ID(`AcrPull`)로 이미지를 가져옴. 관리자 계정 비활성화, 비밀값 없음 |
| Log Analytics 작업 영역 | 30일 보존, 하루 0.1 GB 상한 |

월 약 US$10–12입니다(Container App 약 US$4–6, 레지스트리 약 US$5).

리플리카는 **1개로 유지**하세요. 장애 추적기가 단일 상태 파일에 기록하기 때문입니다.

`DATA_DIR`(`/app/data`)은 `EmptyDir` 볼륨입니다. 컨테이너가 재시작돼도 유지되지만 리플리카가 교체되면(새 리비전, 플랫폼
유지 관리) 초기화됩니다. 아카이브는 약 40초 안에 Azure에서 다시 구성되고, 직접 관측한 장애 타임라인만 새로 시작합니다.
리플리카가 바뀌어도 `state.json`을 유지하려면 `enablePersistentState`를 `true`로 설정하세요(`infra/main.bicep`의 기본값을
바꾸거나 `infra/main.parameters.json`에 추가). 그러면 Azure Files 공유를 마운트합니다. 스토리지 계정 키 접근과 퍼블릭 네트워크
접근이 필요하며, Azure Policy가 이를 강제로 끄는 구독에서는 마운트가 `mount error(13): Permission denied`로 실패합니다. 실패한
시도는 스토리지 계정과 환경의 `state` 스토리지 항목을 남기는데, `enablePersistentState`가 `false`이면 둘 다 템플릿에 없으므로
`azd provision`은 그대로 둡니다. 직접 삭제하세요. 환경 항목을 먼저 지웁니다: `az containerapp env storage remove -g <리소스 그룹>
-n <환경> --storage-name state --yes`, 그다음 `az storage account delete -g <리소스 그룹> -n <스토리지 계정> --yes`.

### 로그

서버는 시작 로그 외에도, 변화를 볼 때마다 한 줄씩 기록합니다: 이벤트의 시작·갱신·종료, RSS 게시물의 등장과 피드에서 사라짐,
새 사후 검토(PIR) 게시, 갱신 실패와 복구입니다. 이 줄들은 Azure가 언제 무엇을 발표했는지에 대한 기록으로(작업 영역의 30일
보존), 페이지 자체는 배포를 거치면 이 기록을 유지하지 못합니다. 예:

```
event started: YG6T-SK8 [warning] "Azure Storage experiencing issues across multiple regions"
event updated: YG6T-SK8 [warning] "Azure Storage experiencing issues across multiple regions" (last update 2026-12-14T00:07:00.000Z)
event cleared: YG6T-SK8 [warning] "Azure Storage experiencing issues across multiple regions"
rss post added: "Azure Front Door - Investigating" (investigating)
post-incident review published: YG6T-SK8 "Post Incident Review (PIR) – Azure Storage – …"
status refresh failed: Azure status page layout changed: no products found
status refresh recovered (failing since 2026-12-14T03:10:00.000Z)
```

환경은 진단 설정(`infra/main.bicep`의 `diagnosticSettings`, 리소스별 테이블)으로 이 콘솔 로그와 시스템 로그를 Log Analytics
작업 영역에 보냅니다. 환경 내장 `log-analytics` 대상은 쓰지 않습니다. 그 방식은 작업 영역 키로 인증하는데, Azure Policy가 키
인증을 끄는(`disableLocalAuth`) 구독에서는 아무 오류 없이 거부되어 아무것도 저장되지 않기 때문입니다. HTTP 요청 로그는 작업
영역의 일일 상한을 소진하지 않도록 일부러 제외했습니다. 포털(Log Analytics 작업 영역 → 로그) 또는
`az monitor log-analytics query`로 조회합니다:

```kusto
ContainerAppConsoleLogs
| where Log matches regex @"\] (event |rss (post|feed)|post-incident review published|\.\.\. and \d+ more|history loaded|\w+ refresh (failed|recovered))"
| project TimeGenerated, Log
| order by TimeGenerated desc
```

서버가 출력한 모든 줄을 보려면 `where` 줄을 빼세요.

작업 영역 없이도 실시간 출력은 `az containerapp logs show -g <리소스 그룹> -n <앱> --tail 50`으로 볼 수 있습니다.
한 줄은 기록된 지 약 5분 뒤에 작업 영역에 도착하고, 진단 설정을 만든 직후의 첫 로그는 10~15분 걸릴 수 있으므로, 변경 직후 테이블이
비어 있어도 로깅이 고장 난 것은 아닙니다.

## 정적 빌드 (GitHub Pages 등 정적 호스팅)

```bash
npm run build:static                  # 실제 Azure 데이터 -> dist/
node scripts/build-static.mjs --demo  # 대신 가상 인시던트
node scripts/build-static.mjs --base /azure-health-page/ --url https://<user>.github.io/azure-health-page
npm run preview                       # dist/를 로컬에서 서비스
```

브라우저가 게시된 데이터로 막대와 가동률을 직접 계산합니다(서버와 같은 모듈을 사용, `public/js/data.js`). 따라서 정적 사이트는
마지막 빌드 시점만큼만 최신입니다. 위의 Container Apps 배포가 실제 라이브 서비스입니다.

## 디렉터리 구조

```
server.js                 진입점 (라이브 또는 DEMO)
src/azure/                상태 페이지, RSS, 히스토리 API, PIR 텍스트 파서
src/model/                카탈로그, 장애 추적기, 인시던트, 가동률 계산, 스토어(갱신 + 영속화), 변경 로그 줄, 데모 데이터
src/server/               HTTP 앱(짧은 응답 캐시 포함), 피드
public/                   빌드 없는 프런트엔드 (ES 모듈 + 스타일시트 1개)
test/                     node:test 스위트와 픽스처
scripts/, src/static/     정적 사이트 빌드와 미리보기
Dockerfile, azure.yaml    컨테이너 이미지와 azd 서비스 정의
infra/                    Azure Container Apps용 Bicep (Azure Verified Modules)
.github/                  CI 워크플로와 Dependabot 설정
```

## 알려진 한계

- 진행 중 이벤트는 실제 사례 세 건으로 확인했습니다: Azure Storage(Warning, 2026년 12월 13~14일)와 Wayback Machine에 보관된
  상태 페이지의 2026년 1월 10일(Critical), 2월 7~8일(Information) 시점입니다. 페이지는 이벤트를 표 위의 블록으로 보여 줍니다.
  이벤트가 진행 중이면 *Current Impact* 탭은 영향받는 서비스의 제품 × 리전 매트릭스가 되고, 모든 지역 표 맨 위에도 같은
  서비스가 *Impacted services* 블록으로 반복되므로, 어느 쪽도 이벤트나 별도 제품으로 읽지 않습니다. 게시물은 제목이나 첫
  문장이 해결됐다고 말하거나 RSS 피드에서 사라질 때만 해결된 것으로 간주합니다. 이벤트 파싱에서 아무것도 찾지 못해도 관측된
  상태 셀이 배너와 막대를 계속 구동합니다.
- 최근 PIR은 사고 후 며칠에서 몇 주 뒤에 게시되므로 최근 2주 정도는 실시간 관측에 의존합니다. 관측은 서버가 처음 실행된
  시점부터만 존재합니다.
- 상태 페이지 파싱은 동기식(5분마다 약 0.8초)이어서 그동안 API 응답이 잠시 멈춥니다.
- `package.json`은 `overrides`로 cheerio의 전이 의존성 `css-what`을 `^8.1.0`으로 고정합니다. `npm audit`이 이 버전을 문제
  없다고 보고하며, 실제 상태 페이지·RSS·히스토리·PIR을 파싱한 결과는 cheerio 기본 6.x와 동일했습니다. cheerio 자체의 범위가
  문제 없는 버전으로 올라가면 이 오버라이드를 제거하세요.
- 이 페이지는 Azure가 공개적으로 발표하는 내용을 보여 줍니다. *내* 구독에 영향을 주는 문제는
  [Azure Service Health](https://portal.azure.com/#view/Microsoft_Azure_Health/AzureHealthBrowseBlade)에만 있습니다.
