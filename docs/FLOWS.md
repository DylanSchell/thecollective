# Flow Diagrams — Feature Request, Bug Report, New Idea

Every arrow is a state transition. Each transition has:
- **Actor** — the role that performs the transition (from the agents table in
  [RESPONSIBILITIES.md](./RESPONSIBILITIES.md)).
- **Decision entity** — WHO decides the transition happens:
  - `det` — deterministic code (the scheduler, dispatcher, API gates/sweeps,
    merge policy, tool wrappers). Pure function of board + git-host state; no
    model involved.
  - `LLM:<role>` — the named agent's judgment call, always executed **inside a
    deterministic lane** (the agent never decides *which* work or *which* lane
    transition — only the *content* of the action: the spec text, the review
    verdict on the real code, the implementation).
  - `human` — an operator/end-user action.

Conventions in the diagrams: rounded nodes = board/lane states; diamonds =
deterministic gates; shaded groups = which entity owns the transition.

```mermaid
flowchart TD
  classDef det fill:#e3f2fd,stroke:#1565c0,color:#0d47a1;
  classDef llm fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20;
  classDef human fill:#fff3e0,stroke:#e65100,color:#bf360c;
  classDef lane fill:#fafafa,stroke:#9e9e9e,color:#424242;

  %% legend
  L1["decision = deterministic code"]:::det
  L2["decision = LLM agent"]:::llm
  L3["decision = human"]:::human
  L4["board lane / state"]:::lane
```

## 1. Feature request → shipped

```mermaid
flowchart TD
  classDef det fill:#e3f2fd,stroke:#1565c0,color:#0d47a1;
  classDef llm fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20;
  classDef human fill:#fff3e0,stroke:#e65100,color:#bf360c;
  classDef lane fill:#fafafa,stroke:#9e9e9e,color:#424242;

  subgraph S0["Entry"]
    F["Human feature request<br/>(#management message / form)"]:::human
    I["Idea (status=open)"]:::lane
  end

  subgraph S1["Seeding & intake (manager)"]
    P["Project (idea stage)"]:::lane
    T["Issue (todo)"]:::lane
  end

  subgraph S2["Spec gate (archi, one item per cycle)"]
    SPEC{"has spec?"}:::det
    SP["Issue + spec + specRank"]:::lane
  end

  subgraph S3["Assignment & dispatch"]
    ASG["Issue assigned<br/>(junior/senior)"]:::lane
    CL{"spec gate +<br/>identity free?"}:::det
    IP["Issue (in_progress) + claim"]:::lane
  end

  subgraph S4["Implementation (dev/junior worker)"]
    IMP["Implementation on<br/>container-local checkout"]:::llm
    RV["Issue (review) + PR back-link"]:::lane
  end

  subgraph S5["Review (archi worker)"]
    RVD{"review_pr verdict"}:::llm
    AP["PR formally APPROVED"]:::lane
    RC["Issue (in_progress) +<br/>feedback note, same PR<br/>(junior-written → senior)"]:::lane
  end

  subgraph S6["Merge & ship"]
    MG{"open + approved +<br/>CI not failing?"}:::det
    DPL["Issue (deploy), owned by the deploy-runner"]:::lane
    DN["Issue (done)"]:::lane
  end

  F -->|"supportbot/manager files idea — LLM:support | LLM:manager"| I
  I -->|"create_project(ideaId): seeds idea + creates project — LLM:manager"| P
  P -->|"create_repo + create_issue: task on project — LLM:manager"| T
  T -->|"peek picks HIGHEST-PRIORITY spec-less todo (one item) — det"| SPEC
  SPEC -->|"no spec: update_issue spec=…, specRank=junior|senior — LLM:archi"| SP
  SP -->|"specRank routes the issue: junior→junior agent, senior→devon — det"| ASG
  ASG -->|"dispatch/claim — det"| CL
  CL -->|"no spec → 409; identity busy → skip — det"| ASG
  CL -->|"claimed: todo → in_progress — det"| IP
  IP -->|"worker run: implement, commit, push — LLM:dev|junior"| IMP
  IMP -->|"open_pr(issueId): auto-advances to review + back-link — det"| RV
  RV -->|"review hold-off: unreviewed PR → archi review worker (oldest first) — det"| RVD
  RVD -->|"APPROVED: verdict is the approval gate — LLM:archi"| AP
  RVD -->|"REQUEST_CHANGES: → in_progress + note, PR kept, no duplicate PR;<br/>junior-written work → senior — det"| RC
  RC -->|"rework dispatch: same issue, push to SAME branch — LLM:dev|junior"| IMP
  AP -->|"merge policy runs immediately + 60s sweep: open+approved+CI ok — det"| MG
  MG -->|"merge → routeMergedIssue — det"| DPL
  MG -->|"non-deployable project → done — det"| DN
  DPL -->|"deploy-runner ships (site container / platform self-deploy), then deploy→done — det"| DN

  %% deterministic recovery back-edges (kept readable as annotations)
  IP -.->|"session end is NOT a transition; dead claim → todo, same dev re-dispatched — det"| T
  RV -.->|"PR-less ghost (10 min grace) → todo — det"| T
  RV -.->|"PR already merged elsewhere → deploy|done — det"| DPL
```

| Transition | Actor | Decision entity |
|---|---|---|
| message → idea | supportbot (from #support) / manager | `LLM:support` / `LLM:manager` — decides a message is a request worth tracking |
| idea(open) → project(idea) + idea(seeded) | ManagerBot | `LLM:manager` — decides which unseeded idea to seed (queue is deterministic: unseeded only) |
| project → issue(todo) | ManagerBot | `LLM:manager` — writes the task; `create_issue` consumes the idea (det) |
| todo → spec written | Archi | `LLM:archi` — writes spec content + junior/senior rank; **the item picked is deterministic** (highest-priority spec-less todo, exactly one per cycle) |
| spec'd todo → assigned | code | `det` — specRank routes it: junior → junior agent, senior → devon; applied at spec-write and re-enforced on every dispatch poll (self-heal); a manual assign contradicting the rank is refused. The manager has no assign capability |
| assigned todo → in_progress | Dispatcher | `det` — `dispatch/claim`; refused 409 without spec AND specRank (spec gate) |
| in_progress → implemented PR | Devon / JuniorBot | `LLM:dev|junior` — writes the code |
| implemented → review + back-link | open_pr wrapper | `det` — `open_pr` records pr_number/pr_repo and advances the lane |
| review → archi review worker | Dispatcher | `det` — review hold-off, oldest unreviewed PR first; already-approved PRs are never re-dispatched |
| review → APPROVED | Archi | `LLM:archi` — verdict on the real code (only outcomes: APPROVED/REQUEST_CHANGES) |
| APPROVED → merged → deploy\|done | merge policy | `det` — open + formally approved + CI not failing ⇒ merge; routed by board state (deployable project → deploy, else done). Runs immediately on APPROVED + re-checked every 60s |
| APPROVED → rework (in_progress + note) | review_pr wrapper | `det` — REQUEST_CHANGES moves the issue back with the feedback note; assignee + open-PR kept. **Junior escalation**: if the rejected work was junior-written, the assignee is deterministically switched to the senior developer (devon) |
| rework → re-implementation | Dispatcher | `det` — re-dispatches the dev (in_progress first); dev pushes to the SAME PR (`open_pr` refuses duplicates). Junior-written rejections were escalated to senior at the verdict |
| deploy → done | deploy-runner | `det` — deterministic runbook: build → up → HTTP-verify → done (site containers on `deploy_port`; platform self-deploy via ff-merge + compose build + image verify). The deploy→done transition is gated to that single exit. |

## 2. Bug report → shipped

```mermaid
flowchart TD
  classDef det fill:#e3f2fd,stroke:#1565c0,color:#0d47a1;
  classDef llm fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20;
  classDef human fill:#fff3e0,stroke:#e65100,color:#bf360c;
  classDef lane fill:#fafafa,stroke:#9e9e9e,color:#424242;

  H["Human posts in #support"]:::human
  TR{"unreplied report?<br/>(support triage dispatch)"}:::det
  RPL["Reply in thread / close"]:::llm
  ISS["Issue (todo) — bug ticket"]:::lane
  SP{"has spec?"}:::det
  SPW["Issue + spec"]:::lane
  ASG["Issue assigned"]:::lane
  CL{"claim: identity free?"}:::det
  IP["Issue (in_progress)"]:::lane
  IMP["Fix on container-local checkout"]:::llm
  RV["Issue (review) + PR"]:::lane
  RVD{"review_pr verdict"}:::llm
  AP["APPROVED"]:::lane
  MG{"open + approved + CI ok?"}:::det
  DPL["Issue (deploy)"]:::lane
  DN["Issue (done)"]:::lane

  H -->|"human posts"| TR
  TR -->|"unhandled report exists — det"| RPL
  RPL -->|"triage: file bug + reply — LLM:support"| ISS
  ISS -->|"spec gate: archi writes spec (one item) — LLM:archi"| SPW
  SPW -->|"manager assigns — LLM:manager"| ASG
  ASG -->|"dispatch/claim (spec gate) — det"| CL
  CL -->|"claimed — det"| IP
  IP -->|"fix + commit + push — LLM:dev|junior"| IMP
  IMP -->|"open_pr: → review + back-link — det"| RV
  RV -->|"review hold-off → archi worker — det"| RVD
  RVD -->|"REQUEST_CHANGES → in_progress rework — det"| IP
  RVD -->|"APPROVED — LLM:archi"| AP
  AP -->|"merge policy — det"| MG
  MG -->|"merged → routeMergedIssue — det"| DPL
  MG -->|"non-deployable → done — det"| DN
  DPL -->|"deploy-runner ships — det"| DN
```

| Transition | Actor | Decision entity |
|---|---|---|
| #support message → triage dispatch | Dispatcher | `det` — unreplied reports are deterministic queue entries |
| triage → reply / bug issue | SupportBot | `LLM:support` — decides it is a bug (vs. a question), files the ticket, replies in the thread |
| bug issue → spec → assign → implement | see feature flow | identical to rows 3–7 of §1 from the spec gate onward |
| review verdict → rework | review_pr wrapper | `det` — REQUEST_CHANGES → in_progress + note (same PR) |
| review verdict → merge | merge policy | `det` — APPROVED + open + CI not failing ⇒ merge immediately / next 60s sweep |

## 3. New idea → tracked work

```mermaid
flowchart TD
  classDef det fill:#e3f2fd,stroke:#1565c0,color:#0d47a1;
  classDef llm fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20;
  classDef human fill:#fff3e0,stroke:#e65100,color:#bf360c;
  classDef lane fill:#fafafa,stroke:#9e9e9e,color:#424242;

  H["Human submits idea (form / message)"]:::human
  ID["Idea (status=open)"]:::lane
  Q{"unseeded open ideas?"}:::det
  SEED["Idea (seeded) + project (idea stage)"]:::lane
  REPO["Project repo provisioned"]:::lane
  ISS["Issue (todo) on the project"]:::lane
  F1["Enters the feature-request flow (§1)"]:::lane

  H -->|"idea filed — human"| ID
  ID -->|"manager peek lists unseeded ideas only — det"| Q
  Q -->|"create_project(ideaId): seeds the idea — LLM:manager"| SEED
  SEED -->|"create_repo: provisions the git repo + seeds main with the initial README — deterministic"| REPO
  REPO -->|"create_issue: task on the project (idea consumed) — LLM:manager"| ISS
  ISS -->|"spec gate onward — det"| F1
```

| Transition | Actor | Decision entity |
|---|---|---|
| human → idea(open) | human | `human` — the idea is captured verbatim (form/message) |
| idea(open) → seeded | ManagerBot | `LLM:manager` — decides the idea is worth a project; the **queue is deterministic** (unseeded only; a seeded idea can never be double-processed) |
| seeded → repo provisioned | ManagerBot | `LLM:manager` — names/describes the repo; `create_repo` is the det mechanism |
| repo → issue(todo) | deterministic | `create_project(ideaId)` seeds the project's initial feature-request ticket from the idea record (title + description, linked to the project) — no LLM; the idea is consumed (`seeded`) in the same write |
| issue → shipped | see §1 | rows 3–11 of §1 |

## Deterministic recovery transitions (apply to every flow)

| Trigger | Transition | Actor | Decision entity |
|---|---|---|---|
| worker crashed mid-run | claim recovery: in_progress → todo (re-dispatch); review claim released, stays in review | API sweep (60s liveness tied to the 45s heartbeat) | `det` |
| session ended w/o PR | claimed in_progress → review (archi arbitrates) | session-end hook | `det` |
| review item w/o PR back-link | PR-less ghost → todo after 10 min grace (assignee kept) | PR-less sweep | `det` |
| PR merged by any means, issue stuck in review | routed deploy\|done | post-merge reconciliation | `det` |
| approved PR not yet merged (CI still running, reviewer token can't merge) | merge retried on the 60s cadence + every dispatch poll | merge sweep (operator token) | `det` |
| zombie session / API restart | stale persisted rows ended; superseded on next connect | liveness sweep | `det` |
