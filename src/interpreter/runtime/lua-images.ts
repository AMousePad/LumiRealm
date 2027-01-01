import { makeSafeLogger } from '../../log/safe-log.js';
import { toStr } from '../../util/coerce.js';
import type { HostApi } from '../host.js';
import type { ModelRouting } from './model-routing.js';
import { isNaiCharacterList, naiCharacterRequest, orientResolution } from './nai-characters.js';

const _logImageGen = makeSafeLogger('runtime.imageGen');

export interface LuaImageDeps {
  readonly api: HostApi;
  readonly lowLevelAccess: boolean;
  readonly characterId: string | null;
  readonly routing: ModelRouting;
}

export function createLuaImages({ api, lowLevelAccess, characterId, routing }: LuaImageDeps): Record<string, unknown> {
  const { imageConnectionId, imageModelOverride, naiSettings } = routing;
  return {
    generateImage: async (
      _id: unknown,
      promptVal: unknown,
      negVal: unknown,
      optionsVal: unknown,
    ): Promise<string> => {
      if (!lowLevelAccess) {
        return 'Error: lowLevelAccess required';
      }
      if (!api.imageGen?.generate) {
        return 'Error: image generation not available on this host';
      }
      try {
        const prompt = toStr(promptVal);
        const negativePrompt = negVal ? toStr(negVal) : undefined;
        let callerParameters: Record<string, unknown> | undefined = undefined;
        if (typeof optionsVal === 'string' && optionsVal.trim().startsWith('{')) {
          try {
            callerParameters = JSON.parse(optionsVal);
          } catch {
            // ignore json parse error
          }
        } else if (typeof optionsVal === 'object' && optionsVal !== null) {
          callerParameters = optionsVal as Record<string, unknown>;
        }

        const { orientation, characters, use_coords, name, ...callerRest } = callerParameters ?? {};
        if (orientation !== undefined && orientation !== 'landscape' && orientation !== 'portrait') {
          return 'Error: Image orientation must be landscape or portrait, received ' + String(orientation);
        }
        if (!isNaiCharacterList(characters)) return 'Error: Image characters must be a list with no gaps or named keys';
        const novelAiRequest = naiCharacterRequest({ characters, use_coords });
        const imageName = typeof name === 'string' && name ? name : undefined;

        const baseParameters: Record<string, unknown> = {};
        if (naiSettings) {
          if (naiSettings.resolution) baseParameters.resolution = naiSettings.resolution;
          if (naiSettings.sampler) baseParameters.sampler = naiSettings.sampler;
          if (typeof naiSettings.steps === 'number') baseParameters.steps = naiSettings.steps;
          if (typeof naiSettings.guidance === 'number') baseParameters.guidance = naiSettings.guidance;
          if (typeof naiSettings.smea === 'boolean') baseParameters.smea = naiSettings.smea;
          if (typeof naiSettings.smeaDyn === 'boolean') baseParameters.smeaDyn = naiSettings.smeaDyn;
          if (typeof naiSettings.seed === 'number') baseParameters.seed = naiSettings.seed;
          if (typeof naiSettings.qualityToggle === 'boolean') baseParameters.qualityToggle = naiSettings.qualityToggle;
          if (typeof naiSettings.ucPreset === 'number') baseParameters.ucPreset = naiSettings.ucPreset;
          if (naiSettings.negativePrompt && !negativePrompt) {
            baseParameters.negativePrompt = naiSettings.negativePrompt;
          }
        }

        const parameters: Record<string, unknown> = { ...baseParameters, ...callerRest };
        if (orientation !== undefined && parameters.resolution !== undefined) parameters.resolution = orientResolution(parameters.resolution, orientation);
        if (typeof parameters.seed === 'number' && parameters.seed < 0) {
          delete parameters.seed;
        }

        const effectiveNegativePrompt = negativePrompt
          ?? (typeof parameters.negativePrompt === 'string' ? parameters.negativePrompt : undefined)
          ?? (naiSettings?.negativePrompt || undefined);

        _logImageGen.info(`generateImage: dispatching prompt="${prompt.slice(0, 100)}" conn=${imageConnectionId ?? '<default>'}`);
        const res = await api.imageGen.generate(prompt, {
          ...(effectiveNegativePrompt !== undefined ? { negativePrompt: effectiveNegativePrompt } : {}),
          ...(imageConnectionId ? { connectionId: imageConnectionId } : {}),
          ...(imageModelOverride ? { model: imageModelOverride } : (naiSettings?.model ? { model: naiSettings.model } : {})),
          ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
          ...(novelAiRequest ? { novelAiRequest } : {}),
        });
        let imageId: string | undefined;
        if (typeof res === 'string') {
          if (res.startsWith('data:')) {
            if (api.images?.uploadFromDataUrl) {
              const up = await api.images.uploadFromDataUrl(res, imageName);
              imageId = typeof up === 'string' ? up : up?.id;
            }
          } else {
            imageId = res;
          }
        } else if (typeof res === 'object' && res !== null) {
          const r = res as { imageId?: string; imageUrl?: string; imageDataUrl?: string };
          if (r.imageId) {
            imageId = r.imageId;
          } else if (r.imageDataUrl && api.images?.uploadFromDataUrl) {
            const up = await api.images.uploadFromDataUrl(r.imageDataUrl, imageName);
            imageId = typeof up === 'string' ? up : up?.id;
          }
        }
        if (imageId) {
          _logImageGen.info(`generateImage: success imageId=${imageId}`);
          return `{{inlay::${imageId}}}`;
        }
        _logImageGen.warn(`generateImage: failed — no image returned`);
        return 'Error: image generation returned no image';
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        _logImageGen.warn(`generateImage: threw — ${msg}`);
        return `Error: image generation failed: ${msg}`;
      }
    },
    // Emits resolved HTML directly. Sentinel wouldn't survive DB write without a re-parse pass.
    getCharacterImageMain: async (_id: unknown) => {
      try {
        if (!characterId) return '';
        const char = await api.characters.get(characterId);
        const imgId = char?.imageId;
        if (!imgId) return '';
        return `<div class="risu-inlay-image"><img src="/api/v1/images/${imgId}" /></div>\n\n`;
      } catch { return ''; }
    },
    // Same shape. Reads active persona avatar.
    getPersonaImageMain: async (_id: unknown) => {
      try {
        if (!api.personas?.getActive) return '';
        const persona = await api.personas.getActive();
        const imgId = persona?.imageId;
        if (!imgId) return '';
        return `<div class="risu-inlay-image"><img src="/api/v1/images/${imgId}" /></div>\n\n`;
      } catch { return ''; }
    },
  };
}
