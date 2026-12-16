import { physicsOutputIds } from '../../deformer/parameter-catalog.js';
import type { Expression3Document, ExpressionParameter, ExpressionRef } from '../../deformer/types.js';
import { validateExpression3Document } from '../../deformer/validate.js';
import { stepExpressionSource } from '../../deformer/snapshot.js';
import { editRig, readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import type { FunctionTool } from '../../harness/function-tools.ts';

export type EditExpressionOptions = {
  /** Optional allowlist of parameter IDs that expressions authored in this step may drive. */
  allowedParameters?: ReadonlySet<string>;
};

type SetExpression = {
  action: 'set_expression';
  revision: string;
  ref: Omit<ExpressionRef, 'source'> & { source?: string };
  doc?: Expression3Document;
  parameters?: ExpressionParameter[];
  merge?: boolean;
  fadeInTime?: number;
  fadeOutTime?: number;
};

type Args =
  | { action: 'list_expressions' }
  | SetExpression
  | { action: 'remove_expression'; revision: string; id: string };

function mergeParameters(base: readonly ExpressionParameter[], patch: readonly ExpressionParameter[]): ExpressionParameter[] {
  const next = base.map(item => ({ ...item }));
  for (const item of patch) {
    const index = next.findIndex(existing => existing.Id === item.Id);
    const normalized: ExpressionParameter = {
      Id: item.Id,
      Value: item.Value,
      Blend: item.Blend ?? 'Add',
    };
    if (index < 0) next.push(normalized);
    else next[index] = normalized;
  }
  return next;
}

export function createEditExpressionTool(context: RigToolContext, options: EditExpressionOptions = {}): FunctionTool {
  const allowedParams = options.allowedParameters;
  const tool = rigTool<Args>('edit_expression', async (args, signal) => {
    if (args.action === 'list_expressions') {
      const { revision, snapshot } = await readRig(context);
      const physOutputs = physicsOutputIds(snapshot.physics);
      const expressions = snapshot.expressions?.expressions ?? [];
      const docs = Object.fromEntries(expressions.map(ref => [ref.id, snapshot.expressionDocs?.get(ref.source)]));
      const controllableInputs = snapshot.parameters.parameters
        .filter(spec => !physOutputs.has(spec.id))
        .map(spec => ({
          id: spec.id,
          name: spec.name,
          min: spec.min,
          default: spec.default,
          max: spec.max,
          writable: !allowedParams || allowedParams.has(spec.id),
        }));
      return { revision, expressions, docs, controllableInputs };
    }

    return editRig(context, args.revision, signal, ({ snapshot }) => {
      const expressions = [...(snapshot.expressions?.expressions ?? [])];
      const expressionDocs = new Map(snapshot.expressionDocs);
      const physOutputs = physicsOutputIds(snapshot.physics);
      const id = args.action === 'set_expression' ? args.ref.id : args.id;
      const index = expressions.findIndex(ref => ref.id === id);

      const requireWritable = (source: string) => {
        if (context.writableExpressions && !context.writableExpressions.some(entry =>
          stepExpressionSource('.', entry) === stepExpressionSource('.', source))) {
          throw Error('Read-only expression: ' + id);
        }
      };

      if (args.action === 'remove_expression') {
        if (index < 0) throw Error('Unknown expression: ' + id);
        requireWritable(expressions[index].source);
        expressions.splice(index, 1);
      } else if (args.action === 'set_expression') {
        if ((args.doc !== undefined) === (args.parameters !== undefined)) {
          throw Error('Provide either doc or parameters');
        }
        const source = args.ref.source ?? id;
        const file = stepExpressionSource('.', source);
        if (!file.startsWith('expressions/')) throw Error('Expected a local expression source');
        requireWritable(source);
        if (expressions.some(ref => ref.id !== id && stepExpressionSource('.', ref.source) === file)) {
          throw Error('Expression file already used: ' + file);
        }

        const existingDoc = index >= 0 ? expressionDocs.get(expressions[index].source) : undefined;
        let nextDoc: Expression3Document;
        if (args.doc) {
          if (args.merge && existingDoc) {
            const fadeIn = args.doc.FadeInTime ?? existingDoc.FadeInTime;
            const fadeOut = args.doc.FadeOutTime ?? existingDoc.FadeOutTime;
            nextDoc = {
              ...existingDoc,
              ...args.doc,
              Type: 'Live2D Expression',
              ...(fadeIn !== undefined ? { FadeInTime: fadeIn } : {}),
              ...(fadeOut !== undefined ? { FadeOutTime: fadeOut } : {}),
              Parameters: mergeParameters(existingDoc.Parameters, args.doc.Parameters),
            };
          } else {
            nextDoc = args.doc;
          }
        } else {
          const baseParams = args.merge && existingDoc ? existingDoc.Parameters : [];
          const merged = mergeParameters(baseParams, args.parameters ?? []);
          const fadeIn = args.fadeInTime ?? existingDoc?.FadeInTime;
          const fadeOut = args.fadeOutTime ?? existingDoc?.FadeOutTime;
          nextDoc = {
            ...(args.merge && existingDoc ? existingDoc : {}),
            Type: 'Live2D Expression',
            ...(fadeIn !== undefined ? { FadeInTime: fadeIn } : {}),
            ...(fadeOut !== undefined ? { FadeOutTime: fadeOut } : {}),
            Parameters: merged,
          };
        }

        const checkedDoc = validateExpression3Document(nextDoc, snapshot.parameters);
        const incomingParams = args.doc ? args.doc.Parameters : (args.parameters ?? []);
        const touchedIds = args.merge && existingDoc
          ? new Set(incomingParams.map(p => p.Id))
          : new Set(checkedDoc.Parameters.map(p => p.Id));
        for (const param of checkedDoc.Parameters) {
          if (physOutputs.has(param.Id)) {
            throw Error(`参数 ${param.Id} 是物理输出参数，由物理求解器驱动，不能写入表情预设`);
          }
          if (allowedParams && touchedIds.has(param.Id) && !allowedParams.has(param.Id)) {
            throw Error(`参数 ${param.Id} 不在本步骤允许编辑的表情参数范围内`);
          }
        }

        const ref: ExpressionRef = {
          ...(args.merge && index >= 0 ? expressions[index] : {}),
          ...args.ref,
          source,
        };
        if (index < 0) expressions.push(ref);
        else expressions[index] = ref;
        expressionDocs.set(source, checkedDoc);
      } else {
        throw Error('Unknown edit_expression action');
      }

      return {
        snapshot: {
          ...snapshot,
          expressions: { version: 1, kind: 'expressions', expressions },
          expressionDocs,
        },
        result: { expressions },
      };
    });
  });

  return {
    ...tool,
    async execute(value, signal) {
      try {
        return await tool.execute(value, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        const message = error instanceof Error ? error.message : String(error);
        return {
          success: false,
          contentItems: [{ type: 'inputText', text: JSON.stringify({ success: false, error: message }) }],
        };
      }
    },
  };
}
