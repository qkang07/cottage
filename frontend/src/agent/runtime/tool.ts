import { z, type ZodIssue } from 'zod';

export interface CottageToolConfig {
  signal?: AbortSignal;
  configurable?: Record<string, unknown>;
}

export type CottageToolSchema =
  | z.ZodTypeAny
  | Record<string, unknown>;

export type CottageToolInput<TSchema extends CottageToolSchema> =
  TSchema extends z.ZodTypeAny ? z.output<TSchema> : unknown;

export interface CottageTool {
  name: string;
  description: string;
  schema: CottageToolSchema;
  invoke(input: unknown, config?: CottageToolConfig): Promise<unknown>;
}

type CottageToolFunction<TInput = unknown> = (
  input: TInput,
  config?: CottageToolConfig,
) => unknown | Promise<unknown>;

export interface CottageToolFields<
  TSchema extends CottageToolSchema = CottageToolSchema,
> {
  name: string;
  description: string;
  schema: TSchema;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const formatPath = (path: Array<string | number>): string => {
  if (!path.length) return '(根参数)';
  return path
    .map((segment, index) =>
      typeof segment === 'number'
        ? `[${segment}]`
        : `${index === 0 ? '' : '.'}${segment}`,
    )
    .join('');
};

const TYPE_LABELS: Record<string, string> = {
  string: '字符串',
  number: '数字',
  integer: '整数',
  boolean: '布尔值',
  array: '数组',
  object: '对象',
  null: 'null',
  undefined: '未提供',
};

const typeLabel = (value: string): string => TYPE_LABELS[value] ?? value;

const printable = (value: unknown): string => {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
};

const formatIssue = (issue: ZodIssue): string => {
  const path = formatPath(issue.path);
  switch (issue.code) {
    case z.ZodIssueCode.invalid_type:
      return issue.received === 'undefined'
        ? `${path}：缺少必填参数，应为${typeLabel(issue.expected)}`
        : `${path}：类型错误，应为${typeLabel(issue.expected)}，实际为${typeLabel(issue.received)}`;
    case z.ZodIssueCode.invalid_enum_value:
      return `${path}：值无效，只能是 ${issue.options.map(printable).join('、')}，实际为 ${printable(issue.received)}`;
    case z.ZodIssueCode.invalid_literal:
      return `${path}：值无效，应为 ${printable(issue.expected)}`;
    case z.ZodIssueCode.unrecognized_keys:
      return `${path}：包含 schema 未声明的参数 ${issue.keys.map(printable).join('、')}，请删除或改用正确字段名`;
    case z.ZodIssueCode.invalid_union: {
      const details = [
        ...new Set(
          issue.unionErrors
            .flatMap((error) => error.issues)
            .map(formatIssue),
        ),
      ].slice(0, 3);
      return `${path}：不符合任何允许的参数结构${details.length ? `（${details.join('；')}）` : ''}`;
    }
    case z.ZodIssueCode.invalid_union_discriminator:
      return `${path}：判别字段值无效，只能是 ${issue.options.map(printable).join('、')}`;
    case z.ZodIssueCode.too_small:
      return `${path}：值过小，${issue.inclusive ? '至少' : '必须大于'} ${printable(issue.minimum)}（${typeLabel(issue.type)}）`;
    case z.ZodIssueCode.too_big:
      return `${path}：值过大，${issue.inclusive ? '至多' : '必须小于'} ${printable(issue.maximum)}（${typeLabel(issue.type)}）`;
    case z.ZodIssueCode.not_multiple_of:
      return `${path}：必须是 ${printable(issue.multipleOf)} 的倍数`;
    default:
      return `${path}：${issue.message}`;
  }
};

const collectRemovedPaths = (
  input: unknown,
  parsed: unknown,
  path: Array<string | number> = [],
): string[] => {
  if (Array.isArray(input) && Array.isArray(parsed)) {
    return input.flatMap((value, index) =>
      index < parsed.length
        ? collectRemovedPaths(value, parsed[index], [...path, index])
        : [],
    );
  }
  if (!isRecord(input) || !isRecord(parsed)) return [];

  const removed: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    if (!Object.prototype.hasOwnProperty.call(parsed, key)) {
      removed.push(formatPath([...path, key]));
      continue;
    }
    removed.push(...collectRemovedPaths(value, parsed[key], [...path, key]));
  }
  return removed;
};

const rootObjectKeys = (schema: z.ZodTypeAny): string[] =>
  schema instanceof z.ZodObject ? Object.keys(schema.shape) : [];

const formatValidationError = (
  toolName: string,
  error: z.ZodError,
  allowedRootKeys: readonly string[],
): string => {
  const issues = error.issues.slice(0, 8).map(formatIssue);
  if (error.issues.length > issues.length) {
    issues.push(`另有 ${error.issues.length - issues.length} 个参数问题未展开`);
  }
  const allowed = allowedRootKeys.length
    ? `\n顶层允许字段：${allowedRootKeys.join('、')}`
    : '';
  return (
    `工具「${toolName}」参数校验失败，工具未执行。\n` +
    `${issues.map((issue) => `- ${issue}`).join('\n')}` +
    allowed +
    '\n请对照当前工具 schema 修正上述字段；不要原样重试，也不要猜测未声明的参数。'
  );
};

export class CottageToolInputValidationError extends Error {
  readonly code = 'COTTAGE_TOOL_INPUT_VALIDATION_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'CottageToolInputValidationError';
  }
}

export const validateCottageToolInput = <TSchema extends CottageToolSchema>(
  toolName: string,
  schema: TSchema,
  input: unknown,
): CottageToolInput<TSchema> => {
  if (
    schema &&
    typeof schema === 'object' &&
    'safeParse' in schema &&
    typeof schema.safeParse === 'function'
  ) {
    const zodSchema = schema as z.ZodTypeAny;
    const schemaToParse =
      zodSchema instanceof z.ZodObject ? zodSchema.strict() : zodSchema;
    const result = schemaToParse.safeParse(input);
    if (!result.success) {
      throw new CottageToolInputValidationError(
        formatValidationError(toolName, result.error, rootObjectKeys(zodSchema)),
      );
    }
    // 当前工具约定以 ZodObject 作为参数根。Zod 默认会静默剥离嵌套对象的
    // 未声明字段，因此对解析前后结构做补充核对；根级 transform/effect 不做
    // 此比较，避免把合法的结构变换误判为未知参数。
    const removedPaths =
      zodSchema instanceof z.ZodObject
        ? collectRemovedPaths(input, result.data)
        : [];
    if (removedPaths.length) {
      const uniquePaths = [...new Set(removedPaths)];
      const shownPaths = uniquePaths.slice(0, 8);
      const more = uniquePaths.length - shownPaths.length;
      throw new CottageToolInputValidationError(
        `工具「${toolName}」参数校验失败，工具未执行。\n` +
          `- schema 未声明以下参数：${shownPaths.join('、')}` +
          `${more > 0 ? `（另有 ${more} 项）` : ''}` +
          '\n请删除这些字段或改用 schema 中的正确字段名；不要原样重试。',
      );
    }
    return result.data as CottageToolInput<TSchema>;
  }
  return input as CottageToolInput<TSchema>;
};

export class CottageDynamicTool<
  TSchema extends CottageToolSchema = CottageToolSchema,
> implements CottageTool {
  readonly name: string;
  readonly description: string;
  readonly schema: TSchema;
  private readonly func: CottageToolFunction<CottageToolInput<TSchema>>;

  constructor(
    fields: CottageToolFields<TSchema> & {
      func: CottageToolFunction<CottageToolInput<TSchema>>;
    },
  ) {
    this.name = fields.name;
    this.description = fields.description;
    this.schema = fields.schema;
    this.func = fields.func;
  }

  async invoke(input: unknown, config?: CottageToolConfig): Promise<unknown> {
    return this.func(
      validateCottageToolInput(this.name, this.schema, input),
      config,
    );
  }
}

export abstract class CottageStructuredTool implements CottageTool {
  abstract name: string;
  abstract description: string;
  abstract schema: CottageToolSchema;

  protected abstract call(
    input: any,
    config?: CottageToolConfig,
  ): Promise<unknown>;

  async invoke(input: unknown, config?: CottageToolConfig): Promise<unknown> {
    return this.call(
      validateCottageToolInput(this.name, this.schema, input),
      config,
    );
  }
}

export const cottageTool = <TSchema extends CottageToolSchema>(
  func: CottageToolFunction<CottageToolInput<TSchema>>,
  fields: CottageToolFields<TSchema>,
): CottageTool => new CottageDynamicTool({ ...fields, func });
