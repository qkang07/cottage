import { describe, expect, it } from 'vitest';
import { buildDoomLoopSoftWarnMessage } from './doomLoop';

describe('doom loop guidance', () => {
  it('tells the model to inspect the last concrete error before retrying', () => {
    const message = buildDoomLoopSoftWarnMessage({
      toolName: 'readFile',
      reason: '同工具连续失败',
      pattern: 'readFile',
      hitCount: 1,
      softLimit: 2,
    });

    expect(message).toContain('最近一次完整报错');
    expect(message).toContain('字段路径、期望类型和允许值');
    expect(message).toContain('不要用相同方式原样重试');
  });
});
