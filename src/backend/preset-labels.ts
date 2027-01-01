declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

type PresetLabelGenerationInput = {
  type: 'raw';
  messages: readonly { role: string; content: string }[];
  connection_id: string;
  model?: string;
  userId?: string;
};

const rawGenerate = spindle.generate.raw as unknown as (
  input: PresetLabelGenerationInput,
) => Promise<unknown>;

export const generatePresetLabels = async (request: {
  system: string;
  user: string;
  connectionId: string;
  userId: string;
}): Promise<string> => {
  const conn = await spindle.connections.get(request.connectionId, request.userId);
  if (!conn) {
    throw new Error(`Connection profile ${request.connectionId.slice(0, 8)}... not found`);
  }
  const result = await rawGenerate({
    type: 'raw',
    messages: [
      { role: 'system', content: request.system },
      { role: 'user', content: request.user },
    ],
    connection_id: conn.id,
    ...(conn.model ? { model: conn.model } : {}),
    userId: request.userId,
  });
  const content = (result as { content?: unknown } | undefined)?.content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('Preset label translation: connection returned no content');
  }
  return content;
};
