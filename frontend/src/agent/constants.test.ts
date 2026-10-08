import { describe, expect, it } from 'vitest';
import {
  buildCottagePlanSystemPrompt,
  buildCottageSystemPrompt,
  buildCottageTaskSystemPrompt,
} from './constants';

describe('Cottage system prompts', () => {
  it('projects the injected host boundary in every public mode', () => {
    const host = {
      hostKind: 'node',
      files: ['Node 文件系统端口'],
      scripts: ['受策略约束的 Node 工具端口'],
      network: ['本地服务网络端口'],
      verification: ['Node 验证 provider'],
      capturedAt: 1,
    } as const;
    const prompts = [
      buildCottageSystemPrompt(undefined, undefined, undefined, undefined, '', '', host),
      buildCottagePlanSystemPrompt(undefined, undefined, undefined, undefined, '', '', [], host),
      buildCottageTaskSystemPrompt(undefined, undefined, undefined, undefined, '', '', host),
    ];

    for (const prompt of prompts) {
      expect(prompt).toContain('运行时身份与能力边界：');
      expect(prompt).toContain('当前宿主：node');
      expect(prompt).toContain('Agent 核心不依赖浏览器');
      expect(prompt).toContain('受策略约束的 Node 工具端口');
      expect(prompt).toContain('不得臆造工具、权限、命令、执行结果或外部访问');
      expect(prompt).toContain('工具调用纪律：');
      expect(prompt).toContain('逐项确认必填项、类型、枚举、范围与嵌套结构');
      expect(prompt).toContain('完整阅读错误中的字段路径、期望类型、允许值与修正提示');
      expect(prompt).toContain('禁止不作分析地原样重试');
      expect(prompt).toContain('同一工具连续失败时，立即暂停重复调用');
      expect(prompt).not.toContain('浏览器隔离 Worker');
      expect(prompt).not.toContain('- - 即使可用 runScript');
    }
  });
});
