# 외부 소프트웨어와 라이선스

확인일: 2026-12-25 · 대상: 이 저장소의 **소스**와 macOS 설치 경로

저장소는 플러그인, 자체 네이티브 보조 프로그램의 소스, 설치 스크립트와 테스트만 제공한다. Pi Roam 본체, SDK, 시스템 이미지, APK, 계정 정보, 테스트 영상, 외부 도구의 배포 파일을 포함하지 않는다. [MIT 라이선스](LICENSE)는 이 저장소 고유의 저작물에만 적용한다. 아래 표는 이 소스가 직접 사용하는 도구 기준이며, 외부 제품 전체를 재배포할 수 있다는 뜻이 아니다.

| 구성 요소 | 라이선스 및 확인 근거 | 사용 방식 |
| --- | --- | --- |
| Pi Roam 1.10.0 | [저장소 루트 MIT](https://github.com/earendil-works/pi/blob/00c9e926bd51bcc1143cad579d745a812913dd27/LICENSE) · [같은 커밋의 패키지](https://github.com/earendil-works/pi/blob/00c9e926bd51bcc1143cad579d745a812913dd27/apps/roam/package.json) | 설치된 호스트의 플러그인 API와 개발 설정을 사용한다. 패키지 자체의 license 필드는 비어 있어 상위 저장소를 확인했다. |
| React 19.3.0 | [MIT](https://github.com/facebook/react/blob/main/LICENSE) | 호스트가 제공하는 UI 런타임. |
| Baguette 0.6.1 | [Apache-2.0](https://github.com/tddworks/baguette/blob/v0.6.1/LICENSE) | iOS 화면과 입력. 별도 프로세스. |
| SimSlim 0.19.0 | [MIT](https://github.com/MobAI-App/simslim/blob/v0.19.0/LICENSE) | iOS 경량 프로필 전용 명령. |
| AXe 2.2.0 | [GPL-3.0-only](https://github.com/cameroncooke/AXe/blob/v2.2.0/README.md#licence) · [전문](https://github.com/cameroncooke/AXe/blob/v2.2.0/LICENSE) | 별도 설치된 `axe … displays`를 실행하고 JSON을 읽어 회전을 판독한다. 선택 사항이며 AXe 코드를 가져오거나 링크하지 않는다. |
| apksim 0.105.0 | [Apache-2.0](https://github.com/aglose/apksim/blob/v0.105.0/LICENSE) · [NOTICE](https://github.com/aglose/apksim/blob/v0.105.0/NOTICE) · [포함 구성 요소별 조건](https://github.com/aglose/apksim/blob/v0.105.0/THIRD-PARTY-NOTICES.md) | APK 미리보기 전용 외부 프로세스. 아카이브에 든 Temurin 런타임(GPLv2 + Classpath Exception), AOSP, Robolectric 등은 각자의 조건을 따른다. 원래 고지 파일을 유지한다. |
| libjpeg-turbo 3.2.1 | [IJG + BSD-3-Clause](https://github.com/libjpeg-turbo/libjpeg-turbo/blob/3.2.1/LICENSE.md) | `encoder.c`를 맥에서 빌드해 설치된 TurboJPEG 동적 라이브러리와 연결한다. |
| TypeScript 6.0.3 · Biome 2.3.5 | [Apache-2.0](https://www.npmjs.com/package/typescript/v/6.0.3) · [MIT OR Apache-2.0](https://www.npmjs.com/package/@biomejs/biome/v/2.3.5) | 개발·검증 전용. |
| Xcode · Simulator · Android SDK | [Apple 개발자 약관](https://developer.apple.com/support/terms/) · [Android SDK 약관](https://developer.android.com/studio/terms) | 각자 설치한 도구를 호출한다. SDK와 시스템 이미지의 개별 약관 및 동봉된 고지가 적용된다. |

## 설치와 재배포의 차이

- `install-native.sh`와 `install-apksim.sh`는 사용자가 직접 실행할 때 [GitHub CLI](https://github.com/cli/cli/blob/trunk/LICENSE)로 업스트림에서 고정 버전을 받고 SHA-256을 대조한다. 원본 배포 파일을 이 저장소나 릴리스에 올리지 않는다.
- AXe를 독립적인 CLI로 실행하는 것과 코드를 포함하거나 AXe 자체를 배포하는 것은 다르다. 후자의 경우 GPL의 고지·대응 소스 제공 조건 또는 별도 라이선스를 먼저 검토한다.
- 외부 바이너리 묶음, 컨테이너 또는 정적 링크된 실행 파일을 배포할 때는 이 문서만으로 충분하지 않다. 정확한 버전별 라이선스·NOTICE·변경 표시·소스 제공 의무를 다시 확인한다. 특히 apksim 본체의 라이선스를 번들 전체에 일괄 적용하지 않는다.
- 제품명은 호환 대상을 식별하기 위한 것이다. Apple과 iPhone은 Apple Inc.의 상표이며, Android는 Google LLC의 상표다. 이 프로젝트는 양사의 공식 제품이 아니다. 플랫폼 표시는 자체 제작한 기기 윤곽과 텍스트를 사용한다. [Apple 상표 지침](https://www.apple.com/legal/intellectual-property/guidelinesfor3rdparties.html) · [Android 브랜드 지침](https://developer.android.com/distribute/marketing-tools/brand-guidelines).

## 저작권 및 고지 원문

### Pi Roam

```text
MIT License

Copyright (c) 2026 Earendil Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### React

```text
MIT License

Copyright (c) Meta Platforms, Inc. and affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### SimSlim

```text
MIT License

Copyright (c) 2026 Interlap

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### TurboJPEG

This software is based in part on the work of the Independent JPEG Group.

```text
The Modified (3-clause) BSD License
===================================

Copyright (C) 2009-2026 D. R. Commander
Copyright (C) 2018-2023 Randy <randy408@protonmail.com>

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

- Redistributions of source code must retain the above copyright notice,
  this list of conditions and the following disclaimer.
- Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.
- Neither the name of the libjpeg-turbo Project nor the names of its
  contributors may be used to endorse or promote products derived from this
  software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS",
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED.  IN NO EVENT SHALL THE COPYRIGHT HOLDERS OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```
