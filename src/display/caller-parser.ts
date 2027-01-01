import { buildEvaluatorContext, type VarReadRecorder } from '../interpreter/evaluator/context.js';
import { evaluate } from '../interpreter/evaluator/scanner.js';
import { lookup } from '../interpreter/evaluator/dispatch.js';
import type { RunPipelineInput } from '../interpreter/evaluator/pipeline.js';
import { ASSET_MACROS, keepMediaMacros } from '../interpreter/evaluator/asset-macros.js';
import type { EvaluatorCtx } from '../interpreter/evaluator/types.js';

const assetPattern = new RegExp(`{{(${ASSET_MACROS})::(.+?)}}`, 'gms');

function replaceAssets(body: string, getContext: () => EvaluatorCtx): string {
  if (!body.includes('{{')) return body;
  const end = body.lastIndexOf('}}') + 2;
  if (end < 2) return body;
  let context: EvaluatorCtx | undefined;
  const replace = (_full: string, type: string, name: string): string => type === 'bg' ? ''
    : lookup(type)!.handler(context ??= getContext(), [name], `${type}::${name}`);
  return body.slice(0, end).replace(assetPattern, replace) + body.slice(end);
}

export function displayAssetBaseline(body: string): string | undefined {
  if (!body.includes('{{')) return undefined;
  const end = body.lastIndexOf('}}') + 2;
  return end >= 2 && body.slice(0, end).search(assetPattern) >= 0 ? body : undefined;
}

export function finalizeDisplayAssets(input: RunPipelineInput, recorder: VarReadRecorder): string {
  return replaceAssets(input.template, () => buildEvaluatorContext({ ...input, commit: false, recorder }));
}

export function parseDisplayCaller(input: RunPipelineInput, recorder: VarReadRecorder): string {
  const context = buildEvaluatorContext({
    ...input,
    commit: false,
    visualize: true,
    recorder,
    reparseMacroResults: false,
    resolveLeaf: keepMediaMacros,
  });
  const body = evaluate(input.template, context);
  return replaceAssets(body, () => context);
}
