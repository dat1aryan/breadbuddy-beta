import {
  cancelPendingAction,
  confirmPendingAction,
  createPendingAction,
} from '../actionService';
import {
  TOOL_REGISTRY,
  executeReadTool,
  getGeminiFunctionDeclarations,
  getToolLabel,
  isWriteTool,
  prepareWriteTool,
} from '../tools';
import type {
  ActionCancelResult,
  ActionConfirmResult,
  ToolExecutionResult,
} from '../types';

export { getGeminiFunctionDeclarations, getToolLabel, isWriteTool, TOOL_REGISTRY };

export async function handleModelToolCall(
  userId: number,
  conversationId: string | null,
  call: { id?: string; name: string; args: Record<string, unknown> },
): Promise<ToolExecutionResult> {
  const toolName = typeof call?.name === 'string' ? call.name.trim() : '';
  if (!toolName || !Object.hasOwn(TOOL_REGISTRY, toolName)) {
    return {
      ok: false,
      kind: 'error',
      result: { error: `Unknown tool "${toolName}".` },
      error: `Unknown tool "${toolName}".`,
    };
  }

  const rawArgs =
    call.args && typeof call.args === 'object' && !Array.isArray(call.args)
      ? call.args
      : {};

  // Auto-execute READ tools safely using authenticated userId
  if (!isWriteTool(toolName)) {
    try {
      const data = executeReadTool(userId, toolName, rawArgs);
      return {
        ok: true,
        kind: 'read_result',
        result: data,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Tool execution failed.';
      return {
        ok: false,
        kind: 'error',
        result: { error: message },
        error: message,
      };
    }
  }

  // NEVER auto-execute WRITE tools: validate, preview, and persist a bound pending action
  try {
    const prepared = prepareWriteTool(userId, toolName, rawArgs);
    const pendingAction = createPendingAction({
      userId,
      conversationId,
      operation: prepared.operation,
      args: prepared.validatedArgs,
      riskLevel: prepared.riskLevel,
      summary: prepared.summary,
      preview: prepared.preview,
    });

    return {
      ok: true,
      kind: 'confirmation_required',
      result: {
        status: 'confirmation_required',
        actionId: pendingAction.id,
        operation: pendingAction.operation,
        riskLevel: pendingAction.riskLevel,
        summary: pendingAction.summary,
        preview: pendingAction.preview,
        message:
          'User confirmation required before executing this change. Do not claim the change is already applied; wait for the user to confirm.',
      },
      pendingAction,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not prepare this action.';
    return {
      ok: false,
      kind: 'error',
      result: { error: message },
      error: message,
    };
  }
}

export function confirmAction(
  userId: number,
  actionId: string,
  argsHash: string,
): ActionConfirmResult {
  return confirmPendingAction(userId, actionId, argsHash);
}

export function cancelAction(userId: number, actionId: string): ActionCancelResult {
  return cancelPendingAction(userId, actionId);
}
