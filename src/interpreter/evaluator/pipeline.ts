
import { evaluate } from "./scanner.js";
import { resolvePositionSlots } from "../../core/preset/position-slots.js";
import {
  buildEvaluatorContext,
  type BuildEvaluatorCtxInput,
  type VarReadRecorder,
} from "./context.js";

export type PipelinePhase = "commit" | "display";

export interface RunPipelineInput extends Omit<BuildEvaluatorCtxInput, "commit"> {
  /** Raw CBS template — card first_mes, bg-html, or a message's stored content. */
  readonly template: string;
  /** Controls the dry-fire gate on mutating handlers. */
  readonly phase: PipelinePhase;
}

export interface RunPipelineOptions {
  readonly recorder?: VarReadRecorder;
  readonly resolveLeaf?: BuildEvaluatorCtxInput['resolveLeaf'];
}

export function runPipeline(input: RunPipelineInput, opts?: RunPipelineOptions): string {
  const commit = input.phase === "commit";

  const ctx = buildEvaluatorContext({
    ...(opts?.resolveLeaf ? { resolveLeaf: opts.resolveLeaf } : {}),
    ...(input.reparseMacroResults !== undefined ? { reparseMacroResults: input.reparseMacroResults } : {}),
    chatId: input.chatId,
    ...(opts?.recorder ? { recorder: opts.recorder } : {}),
    ...(input.userId !== undefined ? { userId: input.userId } : {}),
    ...(input.characterId !== undefined ? { characterId: input.characterId } : {}),
    userName: input.userName,
    charName: input.charName,
    ...(input.personaText !== undefined ? { personaText: input.personaText } : {}),
    character: input.character,
    chat: input.chat,
    variables: input.variables,
    // Risu chatVar.svelte.ts default fallback.
    ...(input.scriptstateDefaults ? { scriptstateDefaults: input.scriptstateDefaults } : {}),
    ...(input.presetDefaultVariables ? { presetDefaultVariables: input.presetDefaultVariables } : {}),
    ...(input.system ? { system: input.system } : {}),
    ...(input.screenWidth !== undefined ? { screenWidth: input.screenWidth } : {}),
    ...(input.screenHeight !== undefined ? { screenHeight: input.screenHeight } : {}),
    ...(input.currentMessageIndexOverride !== undefined
      ? { currentMessageIndexOverride: input.currentMessageIndexOverride }
      : {}),
    ...(input.currentMessageRoleOverride !== undefined
      ? { currentMessageRoleOverride: input.currentMessageRoleOverride }
      : {}),
    ...(input.promptBlockRole !== undefined ? { promptBlockRole: input.promptBlockRole } : {}),
    ...(input.jailbreakToggle !== undefined ? { jailbreakToggle: input.jailbreakToggle } : {}),
    ...(input.legacyMediaFindings !== undefined
      ? { legacyMediaFindings: input.legacyMediaFindings }
      : {}),
    ...(input.modulesByNamespace ? { modulesByNamespace: input.modulesByNamespace } : {}),
    ...(input.lorebook ? { lorebook: input.lorebook } : {}),
    ...(input.positionPt ? { positionPt: input.positionPt } : {}),
    ...(input.cbsContext ? { cbsContext: true } : {}),
    ...(input.visualize !== undefined ? { visualize: input.visualize } : {}),
    ...(input.rmVar ? { rmVar: true } : {}),
    ...(input.runVar ? { runVar: true } : {}),
    ...(input.localVarSink ? { localVarSink: input.localVarSink } : {}),
    ...(input.suppressVarPersist ? { suppressVarPersist: true } : {}),
    commit,
  });

  const prepared = input.positionPt && !input.cbsContext
    ? resolvePositionSlots(input.template, input.positionPt, 5)
    : input.template;

  return evaluate(prepared, ctx);
}
