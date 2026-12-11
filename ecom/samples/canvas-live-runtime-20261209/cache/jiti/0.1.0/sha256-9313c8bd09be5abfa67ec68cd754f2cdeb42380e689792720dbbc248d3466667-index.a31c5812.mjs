"use strict";Object.defineProperty(exports, "__esModule", { value: true });exports.mcpHelper = void 0;var _schema = await jitiImport("./src/schema.mjs");

// Providers accept only a plain object root, so "proposalId is required for commit, status and
// cancel" cannot be a schema branch. The descriptions say it, and execute() answers a call that
// leaves it out with a definite error before anything is sent.
const NEEDS_PROPOSAL = new Set(['commit', 'status', 'cancel']);
const missingField = (input) =>
input.action === 'prepare' && !input.definition ?
'definition' :
NEEDS_PROPOSAL.has(input.action) && !input.proposalId ?
'proposalId' :
undefined;

const mcpHelper = exports.mcpHelper = {
  inject: ['tools'],
  apply(ctx) {
    ctx.tools.register({
      name: 'mcp_manage',
      description:
      'Connect MCP servers to this Agnes Harness (AGH), visible in Settings → MCP. Use prepare with a definition, then commit its proposalId for native user confirmation. Default target is AGH, not another client. Dependencies/add-ons alone are not registration. End this turn after submission; tools become available on later turns. Use list/status to verify actual results. Community stdio defaults to strict sandbox; declare its absolute workspacePath and request workspace-write or network only when needed. off-with-warning requires explicit approval of full host access. Credentials belong in AGH secure settings, never chat.',
      parameters: (0, _schema.object)({
        action: (0, _schema.described)(
          (0, _schema.enumeration)('prepare', 'commit', 'status', 'cancel', 'list'),
          'prepare needs definition; commit, status and cancel need the proposalId prepare returned; list needs nothing.'
        ),
        definition: (0, _schema.described)(
          (0, _schema.optional)(
            (0, _schema.object)({
              serverId: (0, _schema.string)(128),
              displayName: (0, _schema.string)(256),
              transport: {
                [Symbol.for('TypeBox.Kind')]: 'Union',
                anyOf: [
                (0, _schema.object)({ kind: (0, _schema.enumeration)('stdio'), executable: (0, _schema.string)(), args: (0, _schema.array)((0, _schema.string)(), 256) }),
                (0, _schema.object)({ kind: (0, _schema.enumeration)('http', 'sse'), url: (0, _schema.string)() })]

              },
              sandboxProfile: (0, _schema.optional)(
                (0, _schema.enumeration)('strict', 'workspace-write', 'network', 'off-with-warning')
              ),
              workspacePath: (0, _schema.optional)((0, _schema.string)()),
              secretBinding: (0, _schema.object)({ kind: (0, _schema.enumeration)('none') })
            })
          ),
          'Required for prepare.'
        ),
        proposalId: (0, _schema.described)(
          (0, _schema.optional)((0, _schema.string)(80)),
          'Required for commit, status and cancel: the proposalId returned by prepare.'
        )
      }),
      meta: {
        isReadOnly: false,
        isDestructive: false,
        isConcurrencySafe: false,
        isOpenWorld: true,
        replay: 'never',
        costHint: {},
        deferLoading: true,
        discoveryGroup: 'MCP connections',
        requiresApproval: 'never'
      },
      async execute(input, ctx) {
        const missing = missingField(input);
        if (missing)
        return {
          isError: true,
          content: [
          {
            type: 'text',
            text: `mcp_manage ${input.action} needs ${missing}; nothing was sent. Call prepare first and pass its proposalId, or use list to see connected servers.`
          }]

        };
        if (!ctx.mcpManage) throw new Error('AGH_MCP_MANAGEMENT_UNAVAILABLE: use AGH Settings → MCP');
        const result = await ctx.mcpManage.request(input);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      }
    });
  }
}; /* v9-643094c9e640fae7 */
