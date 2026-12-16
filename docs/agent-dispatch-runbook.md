# 에이전트 호출·복구 런북

2026-09-22 정리. 정책은 PROJECT_RULES.md 가 정본이다. 에이전트 이름 → Paseo 실행값(provider/model·모드)은 §0 표가 정본이고, `docs/agent-ops-config.json` 은 보조 실행기(`agent_ops.py`·`gemini_research.py`)가 읽는 모델 설정이다 — 두 곳의 같은 모델 값은 일치시킨다. Codex companion 대체 경로는 2026-12-05 구독 해지로 제거했다(§2). 첫 호출·설치 버전/환경 변경·복구 때 읽고 확인한 같은 계약은 재사용한다. 아래 명령은 사용자 Linux 호스트에서 실행한다. 문서·파일 생성은 호스트에서의 성공 증명이 아니다.

## 0. 기본 실행 표면 — Paseo (2026-11-09 사용자 지시로 herdr 에서 전환)

사용자가 Paseo 앱에서 직접 지켜볼 수 있도록 **외부 에이전트는 모두 Paseo 에이전트(총괄의 하위 에이전트)로 띄운다.** 대상은 Neon(antigravity — 부총괄·운영 전용·대리 총괄·계획 검토), OpenCode 구현자(Neon 구현·DeepSeek·Hy4Flash), Claude 작업자(Opus·Fable), Gemini 조사(antigravity — Hydrogen)다(Gemini 는 2026-11-10 사용자 지시로 Paseo 에이전트 호출로 바꿨다. 메모리 주의는 아래). 2026-11-28 사용자 결정으로 구현·수리는 **총괄 → 부총괄 Neon → 구현자** 순서로 맡긴다(`PROJECT_RULES.md` 「에이전트 배정·검수」).

총괄 Claude는 Paseo MCP 도구(`create_agent`·`send_agent_prompt` 등)로 발주한다. Paseo 0.16.2의 내장 `antigravity-provider` 플러그인은 `process.ts`의 `driverArgs`에서 `mcpServers`를 넘기지 않아 Neon(antigravity) 세션에는 `mcp__paseo__*` 도구가 없다(2026-12-02 조사). Neon은 셸에서 `paseo workspace create`와 `paseo run --no-wait`로 하위 작업자를 띄운다. 2026-11-27 safetyreport Neon도 이 CLI 경로를 사용했다. `ultrafast` 등 `settings.features`가 필요하면 총괄이 `create_agent`로 설정하여 띄우거나, Neon이 CLI로 생성한 세션에 총괄이 `update_agent`로 설정한 뒤 작업서를 전달한다.

헤드리스 `agy -p`·`opencode run`·`nohup`, Claude CLI `claude -p`, Claude `Agent` 서브에이전트로 다른 모델 몫을 대신 돌리는 방식은 기본 경로가 아니다. daemon 장애 등으로 Paseo 자체를 쓸 수 없을 때만 §2·§3·§5·§6의 대체 경로를 쓰고 그 이유를 작업 기록에 남긴다. Codex 경로는 2026-12-05 구독 해지로 없다.

**권한 — 사용자 명시 승인(2026-10-26: "권한 차단당하지 말고", opencode 호출 포함).** 권한 질문이나 샌드박스 때문에 작업자가 멈추거나, 질문이 자동 거부돼 빈 결과로 끝나지 않도록 아래 모드로 시작한다. 모델은 항상 명시한다.

**에이전트 표 — 이 표가 유일한 정본이다**(2026-11-09 사용자 지시). Paseo 에이전트 프로필(`list_profiles`)은 쓰지 않는다 — 비어 있어도 정상이고, 생겨도 이 표가 우선한다. 에이전트 이름은 모든 저장소에서 같은 provider/model 을 가리키고 역할만 저장소마다 다르다. `create_agent` 에는 `provider`=`<provider>/<model>`, `settings.modeId`, `settings.thinkingOptionId` 로 그대로 옮겨 적는다.

| 에이전트 | `provider`(provider/model) | `modeId` | `thinkingOptionId` | 이 프로젝트의 역할 |
|---|---|---|---|---|
| Neon | `antigravity/gemini-4-neon-high` | `full-access` | — | 부총괄(`neon-<작업>`): 묶음의 원인 찾기·구현자 지시·검수·총괄 보고, 어려운 작업은 직접 수정. 운영 전용(`neon-ops`): 설치·서비스 조작·재판독·운영 실행 확인. 대리(임시) 총괄(`neon-deputy`): Claude 총괄이 없을 때. 작은 전용 작업 폴더만 작업 공간으로 준다(아래 메모리 주의) |
| Neon 구현 | `opencode/google-ai-plan/gemini-4-neon` | `build` | `high` | **주 구현(1순위, 2027-01-09 까지)**(2026-12-10 D17, OpenCode Google AI Ultra Plan 정액 요금제라 적극 사용). 제목 `neon-impl-<작업>`. 부총괄·운영 전용·대리 총괄·계획 검토 Neon(`antigravity/gemini-4-neon-high`)과는 다른 세션·역할. 2027-01-10 부터는 D9 순서(DeepSeek 우선·병렬 시 Hy4Flash)로 복귀 |
| DeepSeek | `opencode/opencode-go/deepseek-v4.1-flash` | `build` | `high` | 구현(2027-01-09 까지 2순위, 2027-01-10 부터 우선 배정). 여러 일을 병렬로 할 때 Hy4Flash 와 함께 |
| Hy4Flash | `opencode/opencode-go/hy4-flash` | `build` | `high` | 구현(병렬·보조, 여러 일을 병렬로 할 때 함께). 모델은 hy4-flash 이며 실제 ID 를 `hy4flash_runtime_id` 와 대조한다. Hy4Flash 는 OpenCode 로 띄운다 |
| Neon(계획 검토) | `antigravity/gemini-4-neon-high` | `full-access` | — | `!계획!`·`!계획만!`과 큰 기능의 계획 기술 검토, 5회 규칙 끝 단계의 원인·설계 검토(`neon-plan-<작업>`) |
| Opus | `claude/claude-opus-5-5` | `bypassPermissions` | (기본) | Neon 이 직접 고친 것의 검수(`opus-review-<작업>`), 디자인 |
| Hydrogen | `antigravity/gemini-4-hydrogen-high` | `full-access` | — | 조사·원문 수집·시각 검토(2026-11-28, argon 대체). 조사 담당은 Hydrogen 하나(2026-12-05 사용자 결정). 실제 한도 초과면 다른 모델로 넘기지 않고 총괄에게 알리고 기다린다 |
| Fable | `claude/claude-fable-5-2` | `auto` | (기본) | 필요할 때만 자문. 검수·구현을 대신하지 않는다 |

Sonnet(`claude/claude-sonnet-5-5`)은 2026-11-28 사용자 결정으로 표에서 뺐다(검수는 지시한 Neon).

2026-12-05 사용자 결정으로 구 Codex 역할 Sol 은 DeepSeek(opencode-go/deepseek-v4.1-flash, 유료), 구 Astra 역할은 계획 검토 Neon(Gemini Neon), Hy4Flash 역할은 opencode-go/hy4-flash(유료)로 바꿨다. 무료(-free) 모델과 opencode/ 직접 과금 모델은 쓰지 않는다. Codex 구독은 2026-12-05 해지되어 Codex 실행 경로는 쓰지 않는다(§2). 같은 날 사용자 지시로 DeepSeek·Hy4Flash 는 **항상 thinking `high`**(`settings.thinkingOptionId="high"`)로 띄운다 — 위 표의 `high` 를 생략하거나 낮추지 않는다. 2026-12-10 사용자 결정 D17로 **2027-01-09 까지** OpenCode Google AI Ultra Plan의 **Neon 구현**(`opencode/google-ai-plan/gemini-4-neon`, mode `build`, thinking `high`, 제목 `neon-impl-<작업>`)을 구현 1순위로 추가했다(정액 요금제라 적극 사용, 부총괄·운영·대리·계획 검토 Neon과 별도 세션·역할). **2027-01-10 부터**는 D9 순서(DeepSeek 우선, 여러 일을 병렬로 할 때 Hy4Flash도 함께)로 돌아간다.

- 모드 대응: OpenCode `build`(호스트 `~/.config/opencode/opencode.jsonc` 의 edit·bash·webfetch allow)는 기존 `--auto`, Claude `bypassPermissions`·antigravity `full-access` 는 `--dangerously-skip-permissions` 와 같은 취지다. Codex `full-access` 경로는 2026-12-05 해지로 제거했다.
- 총괄 자신은 사용자가 Paseo 앱에서 Fable(없으면 실제 확인한 Opus)로 띄운다. Claude 총괄이 없으면 대리(임시) 총괄은 표의 Neon 값으로 묶음 Neon과 다른 세션(`neon-deputy`)으로 띄우고, 첫 지시에 대리 총괄 역할과 `.team/HANDOFF.md` 경로를 적는다(2026-11-28 사용자 결정, 대리 총괄을 Astra에서 Neon으로 변경). Claude 총괄이 돌아오면 `HANDOFF.md`로 인계받는다.
- 에이전트 제목은 `<에이전트>-<작업>`(예: `neon-<작업>`, `neon-ops`, `neon-deputy`, `neon-impl-<작업>`, `deepseek-<작업>`, `hy4-<작업>`, `opus-review-<작업>`, `hydrogen-<작업>`, `neon-plan-<작업>`)으로 단다.
- 권한 모드와 아래 「최대 허용」 범위를 따른다(2026-10-31). 남기는 금지는 아래 목록뿐이며 작업서와 사후 검사(`git status --short`, `find <경로> -newer <marker>`)로 지킨다.

**권한 범위 — 최대 허용(2026-10-31 사용자 지시 「권한은 최대한 허락하는 쪽으로 모두 맞추고」).** 위 모드로 띄운 작업자는 작업서의 일을 끝내는 데 필요한 명령을 질문 없이 실행한다.
- 허용: 자기 worktree·작업 브랜치의 파일 쓰기와 커밋(총괄 대리 커밋이 기본이 아니다), 네트워크, 작업 공간 안 패키지·도구 설치, docker·`sudo`, 운영 데이터·로그·컨테이너 상태 읽기, 시험용 일회용 서비스·컨테이너 기동과 정리, 작업서가 지정한 운영 단계(출고·재적재·스냅샷·기기 시험 등)의 실행.
- 남기는 금지(되돌릴 수 없거나 바깥에 영향이 가는 것만): 비밀값·토큰 출력·전송, 실주문·실결제·주문 API, 사용자 승인 없는 원격 push·출고·스토어 업로드, 운영 데이터 삭제·수동 수정(작업서가 지정한 운영 단계 제외), 다른 작업의 worktree 쓰기, 전역 설정(`~/.claude`·`~/.paseo`·셸 rc 등) 변경, 여러 에이전트가 함께 쓰는 공용 서비스(adb 서버·운영 Redis·Paseo daemon 등) 재시작.
- 지킨 여부는 작업서의 사후 검사(`git status --short`, `find <경로> -newer <marker>`, 운영 기록)로 확인한다.

### 절차

총괄 Claude 는 Paseo 에이전트로 실행 중이어야 한다(`PASEO_AGENT_ID` 가 있고 `mcp__paseo__*` 도구가 보임). 하나라도 어기면 소환하지 않는다: Paseo 도구 없음·대상 worktree 없음·모델 ID 불일치. 아니면 바깥에서 사용자의 Paseo 세션을 조작하지 말고 Paseo 안에서 Claude 를 다시 열어 달라고 요청한다. 도구 문법의 정본은 Paseo MCP 도구 설명과 `paseo --help` 다.

1. 작업 공간: 총괄이 작업 worktree 를 준비한 뒤 `create_workspace(isolation="local", path=<WT 절대경로>, title=<작업>, projectId=<기존 프로젝트 ID>)` 로 등록하고 `workspaceId` 를 받는다. **새 Paseo 프로젝트를 만들지 않는다**(2026-11-12 사용자 지적): `projectId` 를 빼면 worktree 마다 프로젝트가 새로 생기므로, 먼저 `list_workspaces` 로 총괄 자신의 작업 공간이 속한 `projectId` 를 확인해 그대로 넘기고, 응답의 `projectId` 가 그 값과 같은지 바로 확인한다. 다르면 에이전트를 띄우기 전에 그 작업 공간을 `archive_workspace` 로 정리하고 다시 등록한다. 이미 등록된 경로는 `list_workspaces` 로 찾아 재사용한다. Paseo 관리 worktree(`isolation="worktree"`)로 브랜치를 만들지 않는다.
2. 기동(2027-01-09 까지 1순위 Neon 구현 예시): `create_agent(title="neon-impl-<작업>", provider="opencode/google-ai-plan/gemini-4-neon", settings={modeId:"build", thinkingOptionId:"high"}, workspaceId=<id>, initialPrompt="작업서 $WT/docs/jobs/todo/<파일>.md 를 읽고 수행하라. 결과는 $WT/<결과경로> 에 쓰고, 끝나면 그 경로와 한 줄 요약만 답하라.", notifyOnFinish=true)`(DeepSeek은 `title="deepseek-<작업>"`, `provider="opencode/opencode-go/deepseek-v4.1-flash"`). agentId 를 작업 기록·`.team/ledger.md` 에 남긴다. Neon 구현·DeepSeek·Hy4Flash 모두 `thinkingOptionId:"high"` 가 필수다.
3. 대기·완료: `notifyOnFinish` 알림(완료·오류·권한 요청)을 받는다. 짧은 폴링·`pgrep`·로그 grep 대기 루프를 만들지 않는다. 필요할 때 `get_agent_status`·`get_agent_activity`(셸에서는 `paseo wait`·`paseo logs`)로 본다.
4. 후속: 같은 작업의 후속은 같은 agentId 로 `send_agent_prompt` 해 세션을 잇는다. 다른 작업·다른 worktree 는 새 에이전트.

- 질문·멈춤: 권한 요청 알림이 오거나 입력 대기·질문에서 멈추면 `list_pending_permissions` 로 읽고, 작업서 범위 안이면 `respond_to_permission`·`send_agent_prompt` 로 답하고 밖이면 사용자에게 묻는다.
- 완료 판정: idle·완료 알림은 입력 대기일 뿐이다. 결과 파일·diff·검사 출력으로 확인한다. agy 는 내부 백그라운드 작업이 남아 있어도 idle 로 보일 수 있다. 응답이 늦다고 같은 프롬프트를 바로 다시 보내지 말고 상태부터 본다.
- 정리: 결과를 회수해 보고한 뒤 **자기가 만든 에이전트만** 곧바로 `archive_agent` 로 정리한다(2026-11-09 사용자 지시). 이어서 그 일에 쓴 작업 공간을 `archive_workspace` 로 정리해 사이드바에서 뺀다(2026-11-28). 응답의 `archivedAgentIds` 가 정리한 에이전트뿐인지, `removedDirectory` 가 `false` 인지 본다. 작업 공간 정리는 폴더를 지우지 않으므로 worktree 는 합쳐졌고 남길 파일이 없음을 확인한 뒤 `git worktree remove` 로 따로 지운다. 아직 쓰는 에이전트가 있는 작업 공간·여러 세션이 함께 쓰는 홈 폴더 작업 공간·남이 만든 작업 공간은 정리하지 않는다. 다른 에이전트·Paseo daemon 은 건드리지 않는다.
- 검수 배정(2026-11-28): 검수는 지시한 Neon 이 한다. Neon 이 직접 고친 것은 별도 Opus 세션이 검수한다. 계획 검토와 5회 규칙 끝 단계는 계획 검토 Neon이다(`PROJECT_RULES.md` 「에이전트 배정·검수」).
- 묶음 검수: Neon 검수와 Opus 검수는 Paseo 에이전트로만 한다. Codex 검수 발주 경로는 2026-12-05 해지로 제거했고, `dispatch-review` 는 명확한 오류로 끝나며 `finish-review` 하위 명령은 없다(§2). 검수 결과는 Neon 보고서(Opus 검수는 지정한 결과 파일)에 적고, agentId·worktree·고정 후보·결과 경로를 `docs/jobs`에 기록한다.

### 부총괄 Neon 묶음 절차 (2026-11-28 사용자 결정)

규칙 정본은 `PROJECT_RULES.md` 「에이전트 배정·검수」다. 아래는 실행 순서다.

**총괄**
1. 일을 묶는다. 같은 코드·기능을 건드리는 일은 한 묶음, 서로 닿지 않는 일은 따로. 한두 줄 문서·문구처럼 제품 동작이 바뀌지 않는 아주 작은 일은 묶지 않고 구현자에게 바로 맡긴다.
2. 묶음마다 브랜치와 worktree 를 만들고(`git worktree add -b neon/<작업> <경로> <base>`, 작은 전용 폴더) 위 절차 1 대로 같은 `projectId` 로 등록한다.
3. 발주서(`docs/jobs/todo/` 또는 `wt/_jobs/<날짜>/`)를 쓴다: 할 일, base SHA, 맡는 파일·기능, 그 묶음이 쓸 공용 자원(공용 파일·운영 서비스·운영 데이터·유료 모델 예산), 보고서 경로, 원인 수리 원칙, 비현실적 시험 금지, 임시 파일 삭제. 큰 기능이나 `!계획!` 요청이면 「지시안을 먼저 보고하고 계획 검토 Neon의 검토를 기다린다」를 적는다.
4. `create_agent(title="neon-<작업>", provider="antigravity/gemini-4-neon-high", settings={modeId:"full-access"}, workspaceId=<id>, initialPrompt="발주서 <경로> 를 읽고 수행하라…", notifyOnFinish=true)`. agentId 를 `.team/ledger.md` 에 적고 감시를 건다. 감시 대상에는 Neon 과, Neon 이 보고서에 적은 하위 작업자를 모두 넣는다.
5. 바로잡을 일(Neon 이 못 하는 일, 다른 커밋의 검사 결과, 표와 다른 모델, 덮는 수리)이 보이면 Neon 에게 지시한다. Neon 이 끊기거나 멈췄을 때만 구현자에게 직접 지시하고 Neon 에게도 알린다.
6. Neon 보고를 받으면 통합하기 바로 전에 직접 감사한다: 검수 결과와 같은 SHA 의 최종 후보 필수 검사 통과를 확인하고, 실제 diff 를 읽어 원인 설명이 코드와 맞는지, 바뀐 파일이 맡긴 범위 안인지, 덮거나 우회한 수리가 없는지 본다. 문제가 있으면 통합하지 않고 Neon 에게 되돌린다. 통과하면 통합하고, Neon 을 archive 한 뒤 묶음 작업 공간을 `archive_workspace` 로 정리하고 묶음 worktree 를 지운 다음 ledger 에 적는다. push·배포는 기존 승인 범위대로 총괄이 한다.

**Neon**
1. 수리면 원인을 코드·로그·원문·실측에서 찾고(파일:줄), 기능이면 고칠 곳의 코드를 파악한다.
2. 구현자마다 묶음 브랜치에서 worktree 를 만들고(`git worktree add -b neon/<작업>-<구현자> <경로> neon/<작업>`) 같은 `projectId` 로 등록한다. 2027-01-09 까지는 Neon 구현(`neon-impl-<작업>`)을 1순위로 적극 사용하고 이어서 DeepSeek → Hy4Flash(병렬·보조) 순으로 띄운다(2027-01-10 부터 D9 순서인 DeepSeek 우선, 여러 일을 병렬로 할 때 Hy4Flash도 함께로 복귀). 띄울 때마다 `notifyOnFinish=true` 로 하고 agentId 를 바로 보고서에 적는다.
3. 구현자 보고를 받으면 고정 커밋에서 검수한다. 통과한 것을 묶음 브랜치에 합친다.
4. 어려운 작업은 Neon 이 직접 고칠 수 있다. 이유를 보고서에 적고 `opus-review-<작업>`(`claude/claude-opus-5-5`, `bypassPermissions`)을 고정 커밋·별도 worktree 에서 띄워 검수받는다. 같은 지적을 구현자가 5회 고쳐도 안 되면 Neon 이 한 번 직접 고치고 Opus 가 검수한다. 그래도 안 되면 멈추고 총괄에게 보고한다(총괄이 계획 검토 Neon에게 넘긴다).
5. 운영 조작이 필요하면 `neon-ops` 에게 후보 커밋·절차·점검할 부분·통과 기준·되돌리는 방법을 보낸다.
6. 통합을 요청하기 전에 고정 커밋에서 최종 후보 필수 검사(`npm run build`, `npm run test:unit`, `npm run test:static` 등 그 저장소의 검사)를 직접 돌리고 명령·종료 코드·선택 건수·SHA 를 보고서에 적는다. 원격 push 는 하지 않는다.
7. 하위 작업자를 archive 하고 그 작업 공간을 정리한 뒤 worktree 와 임시 파일을 지우고, 보고서를 마무리해 총괄에게 알린다.

**운영 전용 Neon(`neon-ops`)**
- 총괄이 띄운다. 설치·서비스 조작·재판독·운영 실행 확인은 이 세션만 한다. 받은 요청을 순서대로 하고 결과(로그·상태·통과 여부)를 요청한 쪽과 총괄에게 보고한다. 한도에 걸리면 다른 모델로 넘기지 않고 총괄에게 알리고 재충전까지 기다린다(2026-12-16 사용자 결정 — `opus-ops` 폐지).

**대리(임시) 총괄 Neon(`neon-deputy`)**
- Claude 총괄이 없을 때 띄운다. `.team/HANDOFF.md`·`ledger.md` 를 읽고 실제 상태와 대조한 뒤 위 「총괄」 순서를 그대로 한다. 자기가 검수한 묶음은 자기가 감사하지 않는다. Claude 총괄이 돌아오면 `HANDOFF.md` 로 인계한다.

**이 저장소에서 확인한 것** — 2026-12-02에 Paseo 0.16.2의 antigravity 세션 MCP 미주입, Neon의 CLI 발주, `gemini-4-hydrogen-high` 조사 세션 정상 기동을 확인했다.

**아직 이 저장소에서 확인하지 않은 것** — Neon의 CLI 발주 시 하위 작업자 완료 알림 수신과 묶음 Neon의 `neon-ops` 직접 요청 경로.

### Gemini(agy) 메모리 주의·빈 결과

- **Gemini(Neon·Hydrogen)도 Paseo `create_agent` 로 띄운다(2026-11-10 사용자 지시).** Paseo 는 agy 를 직접 띄우므로 `systemd-run` 메모리 상한(`MemoryMax=8G`, `MemorySwapMax=0`)을 씌울 수 없다. 2026-10-13 OOM(agy 가 작업 폴더의 git 미추적 파일마다 diff 를 만들어 수십 GB 로 커짐)을 다시 내지 않도록 다음을 지킨다: 저장소 전체가 아니라 **필요한 범위의 작은 전용 폴더(전용 worktree)만 작업 공간으로 준다**, 운영 데이터 폴더(`artifacts/`)는 로컬 `.git/info/exclude` 로 미추적 목록에서 뺀다, 대용량 미추적 자료가 있는 폴더는 작업 공간으로 주지 않는다. 전용 worktree 라는 이유만으로 안전하다고 보지 않고 **띄우기 전에 작업 공간으로 줄 폴더의 미추적 파일 수와 용량을 확인한다**(`git -C "$WT" status --porcelain --untracked-files=all | grep -c '^??'`, `(cd "$WT" && git ls-files --others --exclude-standard -z | du -ch --files0-from=- | tail -1)` — 용량은 반드시 대상 폴더 안에서 센다. 밖에서 돌리면 경로를 못 찾아 `0 total` 이 나오며, 오류 문구가 보이면 0 으로 읽지 않는다). 큰 미추적 자료가 필요한 조사는 필요한 부분만 작은 폴더로 떼어 내거나 일반 프로그램으로 먼저 줄여서 Paseo 로 넘긴다. 일하는 중 메모리가 급히 늘면(`free -g`, `ps -o rss,cmd -C agy`) 자기가 띄운 그 Gemini 에이전트만 멈추고 입력을 줄여 다시 띄운다. §3 의 상한 셸 경로는 §0 대로 Paseo 를 쓸 수 없을 때만 쓴다.
- 조사 호출(2026-11-28 argon 대체, 2026-12-05 사용자 결정으로 Hydrogen 하나): `antigravity/gemini-4-hydrogen-high` 만 쓴다. 실제 한도 초과가 로그·상태로 확인되면 다른 모델로 넘기지 않고 총괄에게 알리고 재충전을 기다린다. 한도 초과가 아닌 오류는 원인을 고쳐 같은 모델로 다시 실행한다. 묶음 Neon 이 한도에 걸리면 다른 모델로 대신 띄우지 않고 총괄이 그 묶음의 Neon 몫을 이어받는다.
- `--sandbox`(셸이 `connecting to sandbox server ... connection reset by peer`로 전부 실패)와 `--mode plan`은 쓰지 않는다.
- 기동 직후 꺼지거나 빈 결과면 `get_agent_activity`·agy 로그로 원인(인증·한도·모델 ID·신뢰 질문)을 확인하고, 고칠 수 있는 원인을 고친 뒤 같은 값으로 한 번만 다시 띄운다.
- **Gemini 쿼터 확인(2026-11-29 사용자 지시, safetyreport·mytradingdesk 와 같음):** Neon·Hydrogen 세션이 「Individual quota reached … Resets in …」로 멈추면 그 문구만 믿고 며칠 못 쓴다고 판단하지 않는다. 먼저 `cd /tmp && agy -p "/usage"` 로 실제 남은 양을 본다(모델 호출 없음, 쿼터를 쓰지 않음). 출력의 `Gemini Models  Five Hour Limit Remaining  <%>  <재충전 UTC>` 와 `Gemini Models  Weekly Limit Remaining  <%>  <재충전 UTC>` 두 줄로 5시간 한도와 주간 한도를 나눠 원장에 적는다.
  - 둘 다 남았는데 세션만 쿼터 오류면 그 세션이 잘못된 쿼터 오류에 갇힌 것이다(11-29 실측: 5시간 77~88%·주간 19~21% 남았는데 Paseo 세션들이 「Resets in 102h」). 그 세션을 정리하고 **같은 모델로 새 세션**을 띄워 보고서·진행 상황을 인계한다. 다른 모델로 바꾸지 않는다.
  - 실제로 0% 면 그 한도의 재충전 시각까지(5시간 한도면 몇 시간, 주간 한도면 그 날짜) 기다리고, 그동안은 「한도」 규칙대로 총괄이 Neon 몫을 하고, 운영 전용 세션은 다른 모델로 대신하지 않고 기다린다(2026-12-16 `opus-ops` 폐지). 조사는 Hydrogen 하나이며, 0% 면 다른 모델로 넘기지 않고 총괄에게 알리고 기다린다. Gemini 모델(Neon·Hydrogen)은 같은 계정 쿼터를 함께 쓴다.
  - Gemini 계정은 다른 프로젝트 총괄과 함께 쓴다. Neon 을 여러 개 띄우기 전에 주간 잔량을 확인한다.

## 1. 실행 유형과 worktree

| 유형 | 모델·용도 | 실제 권한 |
|---|---|---|
| 조사/순수 원문 대조 | Hydrogen(한도 초과 시 총괄에 알리고 대기), 순수 계획 판독 Neon(계획 검토) | 원문 읽기·검색·허용 조사 스크립트. 제품 수정 없음 |
| 격리 검수 재현 | 검수하는 Neon(Neon 직접 수정분은 Opus) | 검수 worktree의 임시 빌드·테스트·보고 쓰기. 제품 원본·커밋·push·배포 금지 |
| 구현 | 2027-01-09 까지 Neon 구현(1순위, 별도 세션) → DeepSeek → Hy4Flash(병렬·보조). 2027-01-10 부터 D9 순서(DeepSeek 우선, 여러 일을 병렬로 할 때 Hy4Flash도 함께). 어려운 작업은 부총괄 Neon | 승인된 자기 구현 worktree의 제품 수정·국소 검사·보존 커밋 |

쓰기 sandbox와 제품 구현 허가는 별개다. 검수에 필요한 쓰기를 막아 증거가 0개인 상태를 정상 검수로 만들지 않는다. 반대로 `--write`를 주고 ‘수정하지 마’라는 프롬프트만으로 운영·다른 worktree까지 보호됐다고 주장하지 않는다.

발주·상태·결과·취소의 cwd는 **해당 작업의 worktree**로 고정한다. 주 저장소로 무조건 복귀하지 않는다. `git rev-parse --show-toplevel`, `git worktree list --porcelain`, 대상 HEAD·dirty·소유 범위를 확인한다. 구현·검수는 별도 공간이고 검수 후보는 고정한다.

worktree를 사용할 때 실제 호스트의 trusted 프로젝트 설정, linked gitdir, 필요한 임시/의존성 캐시 쓰기 경로를 확인한다. 상위 프로젝트 신뢰가 하위 worktree에 자동 적용됐다고 가정하지 않는다. gitignored 실행 설정은 확인된 필요한 사본만 전달한다. Paseo 작업자는 §0의 사용자 승인 모드로 실행한다. 대체 실행기의 권한 오류는 실제 mount·설정·로그로 진단하며 전역 설정의 sandbox 해제·무제한 writable_roots로 고치지 않는다. 제품 원본·다른 worktree를 쓰기 가능 범위에 넣지 않는다.

필요한 의존성 준비는 지정 준비 담당이 실제 lock·설치 상태를 확인한 후 수행한다. 매 호출 무조건 재설치하지 않으며, 병렬 작업이 변경 가능한 node_modules·fixture를 공유하지 않는다. 준비 미완료를 테스트 통과로 바꾸지 않는다.

## 2. 대체 실행기 — Paseo를 쓸 수 없을 때

2026-12-05 사용자 지시로 Codex 구독을 해지했다. Codex companion 직접 호출(`scripts/codex_direct.py`)과 `agent_ops.py`의 Codex 검수 발주 경로를 제거했다. `dispatch-review`는 이제 「Codex 해지로 사용 불가 — Paseo 검수 사용」 오류로 끝나고, `finish-review` 하위 명령은 없다. 쓸 수 없는 Codex 경로로 조사·구현·검수를 대신하지 않는다.

Paseo 자체를 쓸 수 없을 때(도구 없음·daemon 장애)는 아래의 실제로 쓸 수 있는 실행기만 쓴다. 쓸 때는 이유를 작업 기록에 남긴다.

| 역할 | 대체 명령 | 이 호스트에서 `--help`로 확인한 인자(2026-12-05) |
|---|---|---|
| Neon 구현·DeepSeek·Hy4Flash 구현 | `opencode run`(§5) | `--model`, `--auto`, `-s/--session`, `-c/--continue`, `--fork`; `--dir` 없음 |
| Gemini Neon·Hydrogen 조사 | 상한 셸 `agy -p`(§3) | `--add-dir`, `--dangerously-skip-permissions`, `--model`, `--print-timeout`, `--log-file`, `-p` |
| Opus 검수·운영 대체 | `claude -p`(§6) | `-p/--print`, `--model`, `--permission-mode bypassPermissions`, `--output-format` |
| Codex | 없음 — 2026-12-05 해지 | 발주하지 않는다. 필요하면 총괄에게 알린다 |

- 확인한 설치본: opencode v2.2.6, agy 1.5.25, Claude Code. 인자만 확인했고 실제 모델 호출은 하지 않았다.
- Neon 구현·DeepSeek·Hy4Flash의 thinking `high` 는 Paseo `thinkingOptionId` 로 지정한다. `opencode run` v2.2.6 `--help` 에는 thinking/effort 플래그가 없고 `--model` 은 `provider/model#variant` 형식만 받는다. CLI 대체 경로에서 high variant를 설치본으로 확인하기 전에는 이 경로로 Neon 구현·DeepSeek·Hy4Flash를 대체 발주하지 않고 총괄에게 알린다.
- Codex 잡 기록·플러그인 해시 확인·샌드박스 대조 절차는 위 경로와 함께 제거했다. 과거 Codex 잡을 새 잡으로 재발주하지 않는다.

## 3. Gemini 조사 — Hydrogen 하나·한도 초과 시 총괄 보고·대기, 셸 허용, 결과 회수(Paseo 대체 경로는 상한 셸 `agy -p`)

기본은 §0 의 Paseo 에이전트다(2026-11-10 사용자 지시). 아래 상한 셸 경로(`agy -p`·`scripts/gemini_research.py`)는 Paseo 를 쓸 수 없을 때의 대체 경로다. 대체 경로에서도 셸이 필요한 조사는 `--dangerously-skip-permissions`를 붙인다(인쇄 모드의 권한 질문 자동 거부로 빈 출력이 되는 것을 막는다, 2026-10-26 사용자 승인).

조사는 Hydrogen(`gemini-4-hydrogen-high`) 하나로 한다(2026-12-05 사용자 결정. 이력: 2026-10-30 argon 고정, 2026-11-10 3.8 Flash 대체, 2026-11-28 Hydrogen→Flash→Terra). 실제 한도 초과가 로그·상태로 확인되면 다른 모델로 넘기지 않고 총괄에게 알리고 기다린다. 값은 `docs/agent-ops-config.json`의 `models.gemini`(`gemini-4-hydrogen-high`)이며 `scripts/gemini_research.py`는 그 값만 `--model`로 넘긴다(자동 전환 없음). 별도 대체 모델 키는 두지 않는다. 모델 ID는 `agy models`로 대조한다. 실제 사용 모델을 기록한다. `--mode plan`은 기본값으로 쓰지 않는다. 모델에 따라 `--effort`를 거부하므로 붙이지 않는다. 기존 agy·구독 연결을 유지한다. 구 gemini CLI나 별도 API 과금으로 조용히 바꾸지 않는다.

**상한 셸 경로에서는 메모리 상한 필수(2026-10-13 사고):** agy는 작업 폴더의 git 미추적 파일마다 diff를 만든다. 대용량 미추적 운영 데이터가 있는 폴더를 `--add-dir`로 주면 수십 GB까지 커져 시스템 전체 OOM이 나고 편집기·Claude 세션까지 죽는다. 항상 `systemd-run --user --scope --collect -p MemoryMax=8G -p MemorySwapMax=0`으로 감싸고, 저장소 전체 대신 필요한 범위의 작은 폴더를 준다. 운영 데이터 폴더(`artifacts/`)는 로컬 `.git/info/exclude`로 미추적 목록에서 뺀다.

```bash
systemd-run --user --scope --collect -p MemoryMax=8G -p MemorySwapMax=0 \
agy --add-dir "$WORKTREE" --dangerously-skip-permissions \
  --print-timeout 15m --log-file "$JOB_DIR/gemini.log" \
  -p "$(cat "$PROMPT_FILE")" < /dev/null \
  > "$JOB_DIR/gemini-out.md" 2> "$JOB_DIR/gemini-err.log"
```

호스트의 duration·옵션 지원은 설치본으로 확인한다. 모든 작업의 시간을 15분으로 고정하라는 뜻이 아니다. 

```bash
(cd "$WORKTREE" && nohup timeout "$SECONDS_LIMIT" \
  agy --dangerously-skip-permissions -p "$(cat "$PROMPT_FILE")" \
  < /dev/null > "$JOB_DIR/gemini.log" 2>&1 &)
```

외부 관리자는 해당 PID·최종 결과를 회수해야 하며, 이 셸 예시가 Claude 하네스의 완료 알림까지 자동 설치하는 것은 아니다. 가능한 `scripts/gemini_research.py`를 전경 또는 하네스의 알림 연결 실행으로 사용한다. 로그는 작업별 영속 공간에 두고 `/tmp`만을 유일 보관소로 쓰지 않는다.

### 내부 배경 작업 문제의 해결

기존 장애의 본질은 ‘모든 비동기 실행 금지’가 아니라 **결과를 받기 전에 턴이 끝나 후속 단계가 끊기는 것**이다.

- Gemini 내부에서 반환값이 필요한 셸/도구 호출은 전경으로 수행하거나 같은 턴에서 명시적으로 wait·결과 조회를 끝낸다. 완료 전에 출력만 약속하고 종료하지 않는다.
- 외부 실행기가 agy 프로세스를 비동기로 관리하는 것은 허용한다. 다만 종료/로그/결과 파일을 확인한 뒤에만 다음 단계를 호출한다. 단순 PID 생존이나 로그 정체는 성공 증명이 아니다.
- 수집 → 부족한 자료 재수집은 **외부의 명시적인 순차 단계**로 연결한다. 첫 agy 호출의 실제 결과를 저장하고 `agent_ops.py check` 결과를 읽은 후, 필요 항목과 기존 증거 경로를 다음 agy 호출에 전달한다. 인쇄 모드의 가상의 ‘다음 턴’에 의존하지 않는다.
- 결과가 완결됐는데 agy가 유휴 상태로 남는 경우는 실제 최종 산출물을 확인한 뒤 소유한 실행만 종료한다. 출력 0바이트·타임아웃·부분 출력은 미확인이다. 회수되지 않은 내부 배경 작업을 완료로 간주하지 않는다.

셸·git 읽기·검색·조사 스크립트는 허용한다. 과거 ‘셸 전면 금지’·특정 allowlist 개수·일괄 짧은 인자 제한은 폐기한다. 비밀값·실주문·운영 데이터/서비스 변경·다른 작업트리 변경 금지는 유지한다. 실제 환경 거부는 stderr·현재 설정·해당 대화 로그로 진단하고, 고칠 수 있는 원인을 고친 뒤 같은 Gemini 모델로 재실행한다. 한도 초과가 아닌 오류를 모델 전환으로 처리하지 않는다.

## 4. 정식 검수 발주

`check`는 모델을 호출하지 않고 원문 범위 해시·테스트 영수증·소스 불변을 확인해 누적/보충/수리/검수 필요를 반환한다(요구사항 판정은 `not_assessed`). `boundary`는 영역 전환 또는 최종 단계에서 묶음을 닫는다. 검수할 때만 고정 후보의 별도 review worktree를 준비한다. **검수는 Paseo 에이전트로만 한다:** 검수는 묶음 Neon 이 고정 후보에서 직접 한다(§0 「부총괄 Neon 묶음 절차」). Neon 이 직접 고친 것만 그 worktree 를 Paseo 작업 공간으로 등록하고 §0 의 Opus 검수 에이전트(`opus-review-<작업>`)에 발주해, 프롬프트에 지정한 결과 파일로 회수한다. Codex 검수 발주 경로는 2026-12-05 해지로 제거했고, `dispatch-review` 는 명확한 오류로 끝나며 `finish-review` 하위 명령은 없다(§2). Neon 을 부를 수 없으면(agy 경로 없음·로그로 확인된 한도 초과) 다른 모델 검수자로 바꾸지 않고 실패로 멈추며 이유를 결과에 남긴다 — 총괄이 Neon 몫을 직접 해야 한다. 일반 단계에 Claude의 재승인을 끼워 넣지 않는다.

이 코드 설치는 전역 Stop hook·MCP·새 daemon을 설치하지 않는다. 구현 종료/영역 전환 단계가 해당 명령을 실제 호출해야 작동한다. 관련 설정을 조용히 바꾸거나 CI 필수 검사와 혼동하지 않는다.

## 5. WorklazyTools 전용 — Hy4Flash / OpenCode

기본은 §0의 Paseo 에이전트이며 2027-01-09 까지는 Neon 구현(`opencode/google-ai-plan/gemini-4-neon`, `build`, `thinkingOptionId="high"`, 제목 `neon-impl-<작업>`)을 1순위로 적극 사용하고 이어서 DeepSeek(`opencode/opencode-go/deepseek-v4.1-flash`) → Hy4Flash(`opencode/opencode-go/hy4-flash`, 병렬·보조) 순으로 띄운다(2027-01-10 부터 D9 순서인 DeepSeek 우선, 여러 일을 병렬로 할 때 Hy4Flash도 함께로 복귀). Paseo 에서는 같은 agentId 에 `send_agent_prompt` 를 보내 세션을 잇는다. Neon 구현·DeepSeek·Hy4Flash 모두 thinking `high` 가 필수다. 아래 `opencode run`은 Paseo를 쓸 수 없을 때의 대체 경로다.

2027-01-09 까지 Neon 구현(`google-ai-plan/gemini-4-neon`, 정액 요금제라 적극 사용, 부총괄·운영·대리·계획 검토 Neon과 별도 세션·역할), DeepSeek(deepseek-v4.1-flash), Hy4Flash(hy4-flash)가 함께 정식 구현자이며 배정 순서는 Neon 구현 → DeepSeek → Hy4Flash(병렬·보조)다(2027-01-10 부터 D9 순서인 DeepSeek 우선·병렬 시 Hy4Flash로 복귀). 모두 thinking `high` 가 필수이며 이 값을 낮추거나 생략하지 않는다. MyTradingDesk에는 이 실행기를 추가하지 않는다. Hy4Flash의 실제 provider/model ID는 호스트 `opencode models`에서 확인해 작업지시서와 `docs/agent-ops-config.json`의 `hy4flash_runtime_id`에 기록한다. 표시 이름으로 ID를 추정하거나 모델 문자열만 바꿔 다른 실행기로 대신하지 않는다. 기존 OpenCode·구독 연결을 유지한다.

같은 작업·같은 worktree의 정상 후속은 실제 세션 ID로 `-s`를 우선 사용한다. 바로 전 세션이 확실할 때만 `-c`를 사용한다. 같은 worktree 안의 대안·실험에만 `--fork`를 쓰고 부모/자식 ID와 목적을 기록한다. 새 worktree에는 fork를 강제하지 말고 새 세션과 인계 요약을 사용한다. 세션 분기는 파일 격리나 구현 허가가 아니다.

```bash
(cd "$HY4_WORKTREE" && opencode run --auto --model "$HY4_MODEL_ID" \
  -s "$SESSION_ID" "$PROMPT" < /dev/null \
  > "$JOB_DIR/hy4-out.log" 2> "$JOB_DIR/hy4-err.log")
```

설치본 opencode v2.2.6의 `opencode run --help`에는 `--dir`이 없다(2026-12-05 확인). 그래서 worktree로 cd한 뒤 실행한다. `--dir`을 넘기는 기존 실행기(safemap `scripts/muse_dispatch.py` 등)는 쓰기 전에 설치본 도움말로 확인한다.

신규 작업은 세션 옵션을 빼고, 확인된 대안 분기는 같은 명령에 `--fork`를 추가한다. 같은 호출에서 `-c`와 `-s`를 함께 쓰지 않는다. 같은 세션·작업 공간에 동시에 두 실행을 띄우지 않는다. 최신 정책·계획 버전·request mode·구현 허가를 매 인계에 전달한다.

비대화 호출은 **항상 `< /dev/null`**로 stdin을 닫는다. 과거 `init`에서 정지·세션 미생성은 stdin 소켓 대기 실측이 있었으며, inotify 부족으로 단정하지 않는다. 해당 조건을 확인했을 때만 stdin 차단을 적용해 한 번 재시도한다. 실패하면 정확한 소유 프로세스 종료·diff 보존 뒤 DeepSeek로 인계한다.

프로젝트 밖 권한 질문 때문에 헤드리스가 멈추지 않게, 모델이 쓰는 임시 결과는 worktree 안의 gitignored 작업 경로를 사용한다. 과거 경로를 가진 세션을 다른 worktree에 무리하게 연결하지 않는다. 권한 질문은 `--auto`(명시 거부 규칙이 없는 권한 자동 승인, 2026-10-26 사용자 승인)로 넘기고, OpenCode 전역 설정의 권한 규칙은 바꾸지 않는다. 첫 답변이 ‘착수합니다’로 끝난 경우 실제 세션·산출물을 확인해 정상 후속을 보내며 신규 세션을 중복 발행하지 않는다. 상태·결과는 OpenCode의 실제 도구로 확인한다.

### Hy4Flash 작업서 (2026-11-17 사용자 지시 — safetyreport 2026-11-16 결정과 같은 규칙. 2026-12-08: DeepSeek 작업서도 같은 형식. 2026-12-10: Neon 구현 작업서도 같은 형식)

총괄은 구현자(Neon 구현·DeepSeek·Hy4Flash)에게 일을 줄 때 **이 절대로 작업서를 쓴다**(「앞으로 런북지시서 내용대로 주문해」, 2026-11-17). 형식 이름은 「Hy4Flash 작업서」로 두지만 Neon 구현·DeepSeek 에게 줄 때도 같은 형식을 쓴다. 작업서를 쓸 때:
- 작업서 하나에 덩어리 하나를 넣는다. 지켜야 할 규칙은 "문서 몇 절"로 가리키지 않고 문장으로 풀어 적는다. 끝 조건은 3~5줄로 적는다.
- 여러 규칙이 맞물리는 설계·안전 경로(운영 설치·발행 관문·검증 가드·판정 규칙 등)는 구현자에게 주지 않는다.

모든 구현자(Neon 구현·DeepSeek·Hy4Flash) 작업서에 아래 문단을 그대로 붙인다(시험을 늘리라는 요구가 아니다 — 보고하는 방식과 멈추는 기준이다).
1. 검사 명령은 작업서에 적힌 것을 그대로 쓴다. 다른 방법으로 돌렸으면 그 사실을 보고에 적는다.
2. 실패는 사실만 적는다. 실패한 시험은 이름과 오류 첫 줄을 적는다. 원인을 확인하지 못했으면 "원인 미확정"이라고 쓴다. 환경·부하·기존 실패라고 판단하려면 같은 명령을 시작 커밋에서 돌린 결과를 함께 적는다.
3. 규칙이 부딪히거나 작업서와 코드가 다르면 고르지 말고 멈춰서 묻는다.
4. 남기는 것이 있으면 완료가 아니다. 고치지 않고 두는 부분·손대지 못한 부분은 "남긴 것"에 사유와 함께 적는다. 미루는 판단은 총괄이 한다.
5. 시험은 필요한 만큼만. 바꾼 동작을 지키는 시험이 하나는 있어야 하고, 그 시험은 제품이 실제로 부르는 경로를 거친다. 기존 시험의 기대값을 바꿨으면 무엇을 왜 바꿨는지 한 줄씩 적는다.
6. 돌려 놓은 명령은 끝까지 직접 확인하고, 커밋과 보고 마지막 줄까지 쓴 뒤에 멈춘다.
7. 작업서의 소유 파일 밖을 고쳐야 하면 먼저 알린다.

- 구현자의 실행 수치는 참고만 한다. 검수하는 Neon(Neon 직접 수정분은 Opus)이 작업서의 검사 명령을 직접 한 번 돌린다.


## 6. Opus — Paseo를 못 쓸 때: Claude CLI

기본은 §0 의 Paseo `claude/claude-opus-5-5`(`bypassPermissions`)다. Paseo 를 쓸 수 없고 Neon 이 직접 고친 것의 검수나 운영 대체가 필요할 때만 호스트 Claude CLI 를 쓴다. `claude --help`(2026-12-05 확인)의 비대화 실행 형태는 `-p/--print`다.

```bash
(cd "$REVIEW_WORKTREE" && claude -p "$(cat "$PROMPT_FILE")" \
  --model claude-opus-5-5 --permission-mode bypassPermissions \
  --output-format text \
  > "$JOB_DIR/opus-out.md" 2> "$JOB_DIR/opus-err.log" < /dev/null)
```

- `-p/--print`가 비대화 실행이다. `--model`은 alias(`opus` 등) 또는 모델의 전체 이름을 받는다. 이 프로젝트 Paseo 표의 값은 `claude/claude-opus-5-5`다.
- `--permission-mode` 선택지에 `bypassPermissions`가 있다(사용자 승인 범위, §0).
- 결과 파일·diff 로 완료를 확인하고, 실행기 종료를 검수 통과로 쓰지 않는다. `finish-review` 같은 회수 명령은 없다.

## 감시·실패·복구·완료

Paseo 작업자는 `notifyOnFinish` 완료 알림으로 기다린다(§0). 그 밖에도 가능하면 하네스가 완료를 통지하는 실행을 사용한다. 일회성 종료 대기에 만료되는 감시기만 의존하지 않는다. 완료 알림이 없는 별도 `nohup`만 띄워 놓고 대화를 끝내지 않는다. 대기 루프가 필요하면 별도 스크립트와 정확한 잡 ID/PID를 사용하고 `pgrep -f`·넓은 `pkill -f`로 자기 감시기·다른 잡을 잡지 않는다.

상태 문자열·로그 갱신·프로세스·실제 결과를 함께 확인한다. 단순 running·종료 알림·로그 정체만으로 성공을 판정하지 않는다. 실행기 종료·모델 답변·검수 통과·최종 승인·배포는 다르다. 제공 코드의 `completed`는 프로세스 terminal 상태이지 검수 통과가 아니다.

오류는 한도/인증/모델 부재/권한/도구/입력/불완전 결과로 나눈다. 수정 가능한 원인이 확인된 도구 실패만 한 번 재시도하며 동일 실패를 쌓지 않는다. 이 제한은 근거 있는 추가 반박 횟수와 다르다. 실패·모델 교체 시 기존 diff·staged/unstaged·필요한 새 파일·로그·완료 범위를 보존한다. reset·clean으로 지우지 않는다.

정상 질문에는 확인된 같은 세션을 안전하게 잇고, 죽은 잡은 종료·남은 작업을 확인한 뒤 새 잡에 인계한다. 발주/예약/결과를 잃은 경우 상태부터 복구하며 자동으로 동일 작업을 새로 띄우지 않는다. 실행 도구의 내부 스키마가 바뀌면 확인된 스키마로 작은 어댑터를 고치고, 가짜 모델/경로/옵션을 쓰지 않는다.

계획만 종료는 정본화·구현 대기다. 구현 단계 종료는 해당 단계의 필수 검사·차단 해소, 최종 단계는 남은 묶음 검수·최종 통합·승인된 배포 확인까지 구분한다. 문서·운영 도구 유지보수만으로 제품 배포를 시작하지 않는다.
