# 시뮬레이터

**Agent Simulator** · [Agent Plugins](https://agent-plugins.org) for Codex and Cursor, with **native Pi Roam support**.

Apple Silicon 맥에서 iPhone 시뮬레이터와 Android 에뮬레이터를 테스트한다. 에이전트가 조작하는 화면을 보다가 직접 조작하고 다시 넘길 수 있다. 에뮬레이터 없이 자체 빌드 APK의 화면만 확인하는 미리보기도 제공한다.

| 환경 | 플러그인 | 화면 |
| --- | --- | --- |
| **Pi Roam 네이티브** | 루트의 [`ruah.simulator`](plugin.json) | 대화 옆 실시간 패널, 직접 조작, 원본 PNG 저장·대화 초안 첨부 |
| **Codex 로컬** | [Agent Simulator](plugins/agent-simulator/) · 저장소 마켓플레이스 | 요청하면 맥에 별도 뷰어 창 |
| **Cursor** | 동일한 [Agent Plugins 1.0 패키지](plugins/agent-simulator/plugin.json) · 로컬 플러그인 또는 팀 카탈로그 | 같은 맥 뷰어. Cursor 데스크톱 실기 검증 전 |

두 형식은 [기기 엔진](plugins/agent-simulator/core/)을 공유한다. Codex와 Cursor에 Pi Roam을 설치할 필요는 없다. 기기를 다루는 건 로컬 맥이며, 클라우드 에이전트나 실물 휴대폰을 원격 제어하지 않는다.

[설치](#설치) · [공통 플러그인 사용법](plugins/agent-simulator/README.md) · [Pi Roam](#pi-roam-네이티브) · [MIT](LICENSE) · [외부 도구와 고지](THIRD_PARTY_NOTICES.md)

## 설치

### 1. 맥 준비

Apple Silicon, Xcode와 iOS Simulator 런타임, Android SDK(Emulator·platform-tools·arm64 AVD), Homebrew `jpeg-turbo`, GitHub CLI(`gh`)가 필요하다. iOS 회전 판독에는 별도 설치한 AXe를 쓴다. 공통 플러그인을 쓰려면 앱에서 실행할 수 있는 Node.js 24.12 이상도 준비한다.

```sh
git clone https://github.com/klaroworks/agent-simulator.git
cd agent-simulator
# 아래 스크립트를 먼저 검토하고 한 번만 실행한다.
bash install-native.sh
```

고정된 [Baguette](https://github.com/tddworks/baguette/releases/tag/v0.6.1), [SimSlim](https://github.com/MobAI-App/simslim/releases/tag/v0.19.0), [apksim](https://github.com/aglose/apksim/releases/tag/v0.105.0)을 검증하고, 보조 도구와 뷰어를 `~/.local/share/pi-roam-simulator`에 설치한다. 이미 외부 도구를 설치했다면 `bash build-encoder.sh`로 로컬 프로그램만 다시 빌드할 수 있다. 플러그인을 여는 것만으로 다운로드나 설치를 하지 않는다.

### 2. 사용할 앱에 등록

**Pi Roam** — 실행 중인 Pi에 저장소 루트를 등록한다. 기존 `ruah.simulator` 사용자는 같은 소스를 갱신한다. 공통 패키지를 별도로 Pi에 등록하지 않는다.

```sh
pi-roam plugin install "$PWD"
```

**Codex** — 저장소 루트에서 다음 두 명령을 실행한 뒤 새 세션을 연다. [카탈로그](.agents/plugins/marketplace.json)가 스킬과 도구를 함께 등록하므로 `codex mcp add`가 필요 없다.

```sh
codex plugin marketplace add "$PWD"
codex plugin add agent-simulator@klaro-simulator
```

**Cursor** — [로컬 플러그인](https://cursor.com/docs/plugins#test-plugins-locally) 가져오기가 허용된 환경에서 아래처럼 **하위 패키지만** 복사한 뒤 앱을 다시 불러온다. 팀 마켓플레이스는 [저장소 카탈로그](.cursor-plugin/marketplace.json)를 사용한다.

```sh
mkdir -p "$HOME/.cursor/plugins/local"
dest="$HOME/.cursor/plugins/local/agent-simulator"
test ! -e "$dest" && cp -R plugins/agent-simulator "$dest"
```

위 절차는 로컬 설치다. 외부 공식 스토어에 등록됐다는 의미는 아니다. Codex CLI에서 설치와 도구 인식을 확인했고, Cursor는 공통 매니페스트와 카탈로그를 기준으로 구성했다.

### 3. 첫 테스트

> 전용 iPhone 시뮬레이터에서 내가 만든 앱의 첫 화면을 열고, 직접 볼 수 있게 뷰어도 보여줘. 확인이 끝나면 제어권을 반납해.

공통 패키지의 `device-test` 스킬과 도구 다섯 개(`list`, `connect`, `act`, `capture`, `release`)가 보이면 된다. Pi는 대화 옆에, 공통 패키지는 `viewer: true`를 요청할 때만 맥의 별도 창에 화면을 띄운다. **Take control**로 에이전트의 입력과 캡처를 막고 **Hand back**으로 돌려준다. 화면 전송은 로컬 뷰어 전용이며 명시적으로 캡처한 이미지는 모델에 전달된다.

## Pi Roam 네이티브

- 대화 오른쪽 위 `+` → 플러그인 → **시뮬레이터** 또는 ⌘K로 연다. iOS / Android를 누르거나 기기 이름을 눌러 고른다. 목록만 열어도 이미 켜진 기기를 볼 수 있지만, 꺼진 기기는 **기기 켜기**를 눌러야 켜진다.
- **표준**이 기본. **경량**은 빠르게 UI를 검토할 때만. iPhone은 같은 모델·런타임의 빈 기기(`Roam · …`)를 따로 만들어 재사용한다. 기존 앱·데이터를 옮기지 않는다. SimSlim으로 백그라운드 서비스를 줄이되 web, connectivity, store, photos 그룹은 남긴다. 검색·동기화·알림·백그라운드 동작 등의 최종 검증은 표준에서 한다. Android 경량은 AVD를 읽기 전용으로 열고 해상도를 그대로 유지한다. CPU 2코어, 메모리 1280MiB, 30Hz를 요청하고 카메라를 끈다. **종료하면 이번 실행의 설치와 변경이 사라진다**. 두 모드 모두 창 없이 실행하며 에뮬레이터 오디오는 끈다.
- 화면을 누르거나 **직접 조작**을 누른다. 탭, 길게 누르기, 끌기, 휠, 키보드. 한글은 먼저 기기에서 입력할 칸을 누르고 키보드 버튼을 쓴다. 기기의 클립보드를 쓸 수 있다. **조작 종료**나 Esc로 넘긴다. 에이전트가 조작 중이면 먼저 직접 조작을 눌러야 한다. 다른 사람이 직접 잡은 제어권은 빼앗지 않는다.
- 사진기는 **원본 PNG 저장**, 클립은 **이 대화 입력창에 첨부**. 자동 발송하지 않는다. 첨부에는 그 세션의 Files 업로드 권한이 필요하다. 앱에서 파일 다운로드를 지원하지 않으면 웹에서 저장한다. 오른쪽 •••에서 새로고침, 화면 전송 정지, 테두리, 텍스트 입력, 앱 전환, Android 화면 깨우기, 직접 켠 기기 종료를 고른다.
- 닫거나 다른 탭으로 가면 화면 전송을 끊는다. 같은 기기를 같이 보는 창이 있으면 한 전송을 공유한다. 처음부터 켜져 있던 기기는 이 플러그인이 끄지 않는다. 마지막 화면과 제어권이 사라지면 아래 대기 시간 후 플러그인이 켠 기기만 끈다. 경량 iPhone은 끄더라도 지우지는 않는다. 필요 없으면 Device Hub에서 해당 `Roam · …`만 직접 지울 수 있다.

## 작업 종료와 다시 연결

같은 맥 사용자의 여러 호스트가 같은 기기를 동시에 잡지 못하도록 OS 파일 잠금을 사용한다. 플러그인이 켠 기기는 재연결 대기 중에도 원래 프로세스가 보유한다. 다른 앱에서 쓰려면 종료까지 기다린다. 플러그인 밖의 ADB와 simctl 명령까지 차단하지는 않는다.

공통 패키지는 작업마다 `connect`가 돌려준 `id`와 `lease`로 `release`를 호출한다. 연결 종료·취소·비활성 제한도 처리한다. 모든 호스트에서 답변 종료 알림을 받을 수는 없다. 아래의 실행 종료 훅과 자동 패널 동작은 **Pi Roam 전용**이다.

- 정리 단위는 **한 에이전트가 한 대화에서 답변을 끝낼 때까지의 작업**이다. 도구를 호출할 때마다 부팅하지 않는다. 작업이 끝나거나 중단·실패하면 해당 작업의 제어권만 반납한다. 메인 에이전트와 서브에이전트도 별개다. 다른 작업이나 직접 조작 중인 사람의 연결은 유지한다.
- 에이전트가 자동으로 연 창은 작업이 끝나면 **15초** 동안 마지막 동작을 보여 준 뒤 전송을 멈춘다. **계속 보기**나 **직접 조작**을 선택하면 열린 동안 유지한다. 직접 연 창에는 시간제한이 없다. **다시 보기**로 돌아오면 같은 기기를 이어 쓴다.
- 화면을 보고 있는 창과 제어 중인 에이전트가 모두 없을 때만 대기한다. **APK 30초, iPhone 1분 30초, Android 2분**. 이 시간 안에 재연결하면 종료 예약을 취소한다. 맥 메모리가 부족하면 더 일찍 종료한다. 종료하면 APK의 임시 상태와 경량 Android 변경은 사라진다.
- 에이전트가 플러그인으로 새로 켠 Android는 미사용 3초 후 지원되는 SDK에서 가상 CPU까지 멈춘다. 메모리는 종료까지 남는다. SDK의 인증된 `getVmState`/`setVmState`만 쓰고, 프로세스와 시작 시각을 확인한다. 다시 연결하면 화면이나 입력 전에 깨운다. 지원하지 않는 환경은 종료 예약만 유지한다. 직접 켰거나 외부에서 실행한 에뮬레이터는 일시정지하지 않는다. 새 부팅 스냅샷은 저장하지 않는다.

## Android 초경량 · APK 미리보기

1. **Android → 초경량**. 이미 Android 화면이 열려 있다면 위쪽 **APK** 버튼이나 기기 목록의 **APK 미리보기**를 쓴다. AVD가 없어도 된다. iPhone, 기존 Android, 그 안의 앱은 건드리지 않는다.
2. **신뢰하는 자체 빌드만** 선택하거나 놓는다. 단일 `.apk`, 최대 512MiB. AAB, 분할 APK 세트, x86 전용 라이브러리는 지원하지 않는다. 파일을 고르는 것만으로는 실행하지 않는다. 직접 빌드했음을 확인하고 **미리보기 시작**을 누른다. 휴대폰에서 선택해도 실행되는 곳은 이 맥이다.
3. 별도 홈·앱 전환기 없이 화면을 조작한다. 기본은 WebView가 꺼져 있어 웹 영역이 빈 화면이다. 웹 화면이 꼭 필요하면 시작 전 **WebView 표시**를 체크한다. 이 경우 맥 WebKit을 쓰며 격리 범위가 줄어 localhost의 서비스에도 접근할 수 있다. 앱을 바꿀 때는 **••• → 미리보기 종료**. 종료 시 임시 사본과 앱 상태만 삭제된다. 직접 저장한 PNG와 대화에 첨부한 파일은 남는다.
4. **실제 Android가 아니다.** [apksim 0.105.0](https://github.com/aglose/apksim/releases/tag/v0.105.0)이 API 37 환경을 흉내 낸다. adb, Google Play 서비스, 외부 네트워크, 소리는 없다. WebKit과 Android Chromium의 차이, 네이티브 라이브러리 및 멀티프로세스 제약이 있다. 화면 크기도 약간 다를 수 있다(실측: 요청 1080×2400, 앱 PNG 1078×2399). 로그인·알림·실제 브라우저·픽셀·최종 검증은 **표준**에서 한다. [공식 제약](https://apksim.dev/latest/limitations/)

맥에서 앱 코드를 직접 실행한다. 샌드박스와 파일 검사는 **출처가 불명확한 앱을 안전하게 만드는 장치가 아니다**. 외부에서 받은 APK는 열지 않는다. 기본은 apksim의 강화된 macOS 격리 프로필(beam 서비스는 사용하지 않음), WebView는 명시적으로 선택한 경우에만 일반 로컬 샌드박스를 쓴다. 둘 다 `--no-network`, `--no-autofill`, 전용 상태 폴더를 쓰며 앱을 미리 띄워 두지 않는다. 파일 선택 시 WebView와 신뢰 확인은 초기화된다.

## Pi Roam 에이전트가 테스트할 때

맥에서 작업하는 세션의 `ruah__simulator__tools`를 쓴다. 도구별 사용 여부는 프로젝트·세션의 에이전트 도구에서 설정한다.

1. `list({})`로 기기를 확인한다. 다른 세션의 기기를 차지하지 않는다.
2. `connect({id})`로 켜진 기기에 연결한다. 검증용 기기를 켤 때만 `start:"standard"` 또는 `start:"light"`를 추가한다. 연결 시점에 이 세션을 보고 있으면 대화 옆에 해당 기기가 열린다. 나중에 들어왔을 때는 + 메뉴에서 연다. 앱 설치와 빌드에는 **반환된** `serial`(UDID 또는 adb serial)을, 후속 도구에는 **반환된** `id`를 쓴다. 구체적인 기기를 지정하며 `booted`나 `shutdown all`을 쓰지 않는다.
   - 초경량은 기기 ID 대신 `connect({apk:"app/build/outputs/apk/debug/app-debug.apk",ownBuild:true})`. **현재 세션의 맥 작업 폴더 안에서 직접 빌드한 신뢰할 수 있는 APK**만 허용한다. 필요한 경우에만 `webView:true`를 추가한다. 반환값은 `preview:true`이며 serial이 없다. `list`에서 이 세션의 `mode:"preview"`와 `webView`를 확인한다. 재연결은 반환받은 `id`로 한다. 캡처를 Android 기기 검증 결과로 보고하지 않는다.
3. `act({id,gesture:{kind:"tap",x:.5,y:.3}})`처럼 화면 기준 0~1 좌표로 누른다. swipe, button, key, text도 된다. 배달 응답이 성공 판정은 아니다. `image((await tools.ruah__simulator__tools__capture({id})).image)`로 필요한 순간만 확인한다. 사람의 직접 조작 중에는 입력과 캡처가 거절된다. 외부 셸의 직접 실행은 가로채지 못하므로 제어를 돌려주기 전에는 다른 경로로도 조작하지 않는다.
4. 검증이 끝나는 즉시 `release({id})`로 반납한다. 깜빡해도 `onRunEnd`가 실행별 식별자로 정리한다. 워커가 사라져 알림이 오지 않아도 마지막 시뮬레이터 호출 후 3분이면 제어권이 만료된다. 다른 사용자도 없으면 대기 시간을 더하지 않고 종료한다. 긴 빌드는 끝내고 연결하며 작업마다 `connect({id})` 후 반환된 serial을 사용한다. `list`의 `idleUntil`은 재사용 가능한 최대 시각(Unix ms)이다. 별도 셸로 기기를 켜면 자동 정리 대상이 아니다.

## 개발 및 복구

- Pi Roam 1.10.0의 `SessionParts.sidePart`를 사용한다. 끄려면 작업을 마친 뒤 Plugins에서 **시뮬레이터**를 끈다. Xcode 업데이트 후에는 [Device Hub 입력 간섭](https://github.com/tddworks/baguette/issues/77)을 확인한다. 사용자 앱을 종료하거나 AVD 설정 파일을 패치하지 않는다.
- 개발 검증: Node 26.15.1 이상과 Pi Roam 1.10.0 개발 의존성이 필요하다. npm에 해당 버전이 없으면 일반 `npm install`만으로는 설치되지 않는다. 이때는 [Pi의 로컬 릴리스 안내](https://github.com/earendil-works/pi/blob/00c9e926bd51bcc1143cad579d745a812913dd27/apps/roam/docs/writing-plugins.md)대로 일치하는 릴리스 패키지를 준비한다. 의존성이 준비되면 `npm run check`, `npm test`를 실행한다. 로컬 절대 경로나 릴리스 파일은 커밋하지 않는다.
- UI 테스트는 격리된 Pi와 전용 테스트 기기에서 진행한다. `RUAH_SIMULATOR_HOME`은 테스트 환경에서 사용할 맥 홈 경로이고, `RUAH_SIMULATOR_DEVICES`는 표준 기기 목록(UDID·AVD 이름을 쉼표로 구분)이다. 평소 쓰는 Pi에서는 둘 다 설정하지 않는다.

## 라이선스

플러그인의 자체 코드와 문서는 [MIT 라이선스](LICENSE)로 제공한다. 복사하거나 배포할 때 저작권 표시와 허가문을 유지한다. 별도로 설치하는 도구와 SDK에는 [각자의 라이선스](THIRD_PARTY_NOTICES.md)가 적용된다. `package.json`의 `private: true`는 실수로 npm에 게시하는 것을 막기 위한 설정이다.

## 구현과 경계

Pi 네이티브 진입점은 저장소 루트에, 공통 플러그인의 stdio 진입점은 `plugins/agent-simulator/server.ts`에 있다. 아래의 기기 코드는 `plugins/agent-simulator/core/`, 네이티브 소스는 `plugins/agent-simulator/native/`에 있다.

- `server.ts`, `peer.ts`: 소유자 전용 1회용 서명 주소. 권한을 잃으면 끊는다. 브라우저용 포트나 별도 웹 서버를 열지 않는다. 에이전트는 자기 세션과 이 맥의 Work 권한을 확인한다. 프레임을 대화나 상태 저장소에 쌓지 않는다.
- `rack.ts`, `devices.ts`: 맥 단일 관리자. 플랫폼별 한 대까지 새로 켠다. 메모리 압박 또는 심한 부하(1분 평균 부하가 논리 코어 수의 4배 이상)일 때 부팅을 보류한다. 새 Android는 부팅 플래그가 켜진 뒤 포커스가 있는 창을 두 번 확인하고, 그때 응답 없음 대화 상자가 보이면 준비 완료로 취급하지 않는다. 이후 실행까지 보장하지는 않으므로 실제 검증에는 앱 상태도 확인한다. `footprint.c`는 기기 프로세스 트리의 phys_footprint(압축·스왑 포함)를 합산한다. 사용 중인 기기는 이름 외에 프로세스와 시작 시각까지 확인한다. 실행한 기기와 iOS 화면 프로세스에는 종료를 감시하는 작은 대기 프로그램을 붙인다. 평소에는 입력을 기다리며, 서버가 비정상 종료되면 같은 프로세스인지 다시 확인하고 정리한다.
- `apk-files.ts`, `apk-host.c`, `apk.ts`, `apk-protocol.ts`: 소유자 화면은 Pi 소켓에서 256KiB 한 조각씩 디스크 기록을 확인하며 전송한다. 사용자 경로는 받지 않는다. 에이전트는 작업 폴더 내 파일만 복사한다. 기기 목록과 제어는 미리보기를 연 세션에 한정한다. 이 Pi에서 세션당 하나, 최대 세 세션까지. 앱별 0700 임시 폴더와 해당 JVM만 관리한다. JVM이 선택한 127.0.0.1 임시 포트의 소유 프로세스를 확인하고 일회성 FIFO로 전달한 무작위 키로 인증한다. 보이지 않으면 JPEG 연결을 끊고 마지막 연결·제어권이 사라진 뒤 최대 30초 후 종료한다. 상위 서버가 죽으면 대기하던 감독 프로세스가 자식과 임시 디렉터리를 정리한다. 표시 메모리는 macOS phys_footprint(앱과 식별 가능한 WebKit 보조 프로세스) 추정치로, 플러그인 전체 비용이나 물리 RAM 차이가 아니다.
- `stream.ts`, `grpc.ts`, `encoder.c`: iOS는 변경된 프레임만 보내는 MJPEG, Android는 에뮬레이터 자체의 로컬 gRPC 화면을 축소된 크기로 공유 메모리에서 읽는다. 빠른 경로를 쓸 수 없으면 Android는 ADB 저속 보기로 전환한다. 예를 들어 외부에서 띄운 창 없는 에뮬레이터가 발견 파일을 남기지 않은 경우, 이 SDK의 프로세스와 로컬 콘솔·ADB 포트 쌍을 확인한 뒤에만 연결한다. 포트를 확인할 수 없거나 같은 AVD가 여럿이면 새로 켜거나 임의로 연결하지 않는다. 평균이나 보장 수치가 아니라 관찰 시 최대 12fps, 조작 시 최대 30fps. 창마다 전송 중 한 장, 대기 한 장만 유지하며 정지 화면은 다시 보내지 않는다.
- `display.ts`, `touch.tsx`, `link.ts`: React 밖에서 한 캔버스를 갱신하고 매 프레임 bitmap을 반환한다. 긴 대화나 다른 창에 새 이미지 DOM을 만들지 않는다. 가로·세로에 맞춰 터치를 역변환한다. 캡처는 스트림의 JPEG가 아닌 별도 원본 PNG이다.
