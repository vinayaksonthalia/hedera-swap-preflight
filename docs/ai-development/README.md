# AI development artifacts

These are copies of the available project-specific research prompt, implementation prompts, and planning documents. The archived documents preserve their original conclusions and may describe features that were deferred or later changed. Local absolute paths and private chat URLs were removed.

| Artifact | Role |
| --- | --- |
| [Deep research prompt](09_antigravity_deep_research_prompt.md) | Sponsor, precedent, and feasibility research |
| [Build decision](10_hedera_build_decision.md) and [resource audit](10a_resource_and_precedent_audit.md) | Candidate comparison and evidence |
| [Early build prompt](11_antigravity_first_build_prompt.md) | Initial Testnet transaction scope, superseded by the implementation plan |
| [Red-team brief](12_final_hedera_build_brief.md) | Technical objections and acceptance cases |
| [Product spec](13_hedera_swap_preflight_product_spec.md) | Intended workflow and trust boundaries |
| [Implementation plan and kickoff prompt](14_hedera_antigravity_implementation_plan.md) | Build stages and passing evidence |
| [Workbench build prompt](workbench-build-prompt.md) | Read-only interface and its verification criteria |
| [Follow-up build prompt excerpts](follow-up-build-prompts.md) | HCS, durable intents, operator review, and recovery isolation |
| [Supervised settlement and judging handoff](supervised-settlement-prompts.md) | Later build instructions, verification criteria, approval boundaries, and demo production |

Antigravity and Codex assisted with implementation and tests across `src/` and `test/` and with documentation. Examples include the [model adapter](../../src/adapters/model.ts), [policy evaluator](../../src/preflight/evaluator.ts), [workbench UI](../../src/web/index.html), [supervised CLI](../../src/cli/supervisedSettlement.ts), [HCS publisher](../../src/hcs/testnetPublisher.ts), [challenge fixtures](../../test/fixtures/challenge-cases.ts), and [supervised CLI tests](../../test/supervised-cli.test.ts). Claude and Gemini provided design and judging feedback. Groq and local Ollama were used for advisory evaluation. Codex assisted with screen capture, editing, and captions for the demo. The builder selected the product direction, set the spend boundary, explicitly approved the Testnet write steps, and recorded the narration.

The [build log](../build-log.md) records implementation decisions and results. This archive contains project files and recovered build instructions. It is a partial archive of the working chats.
