import type { Handler, HandlerCallCtx } from './types.js';

interface ConnectionDTO {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly model: string;
  readonly is_default: boolean;
}

export interface ConnectionsHandlerDeps {
  readonly listConnectionsForUser: (userId: string) => Promise<readonly ConnectionDTO[]>;
  readonly listImageConnectionsForUser: (userId: string) => Promise<readonly ConnectionDTO[]>;
  readonly log: { readonly info: (m: string) => void; readonly debug: (m: string) => void; readonly warn: (m: string) => void };
}

export function createConnectionsHandlers(deps: ConnectionsHandlerDeps): {
  readonly request_connections_list: Handler<'request_connections_list'>;
  readonly request_image_connections_list: Handler<'request_image_connections_list'>;
} {
  async function read(list: (userId: string) => Promise<readonly ConnectionDTO[]>, type: string, ctx: HandlerCallCtx) {
    try {
      const connections = await list(ctx.userId);
      deps.log.debug(`${type}: returning ${connections.length} connection(s) for user=${ctx.userId}`);
      return { connections };
    } catch (err) {
      const error = ctx.errMsg(err);
      deps.log.warn(`${type} failed: ${error}`);
      return { connections: [], error };
    }
  }

  return {
    request_connections_list: async (msg, ctx) => {
      ctx.send({ type: 'connections_list_pushed', ...await read(deps.listConnectionsForUser, msg.type, ctx) }, ctx.userId);
    },
    request_image_connections_list: async (msg, ctx) => {
      ctx.send({ type: 'image_connections_list_pushed', ...await read(deps.listImageConnectionsForUser, msg.type, ctx) }, ctx.userId);
    },
  };
}
