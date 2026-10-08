import { describe, expect, it } from 'vitest';
import {
  normalizeEnabledTools,
  optionalToolGroupsFromNames,
  optionalToolNamesForGroups,
  OFFICE_TOOL_NAMES,
} from './toolCatalog';

describe('toolCatalog', () => {
  it('normalizeEnabledTools keeps only known optional tools', () => {
    expect(
      normalizeEnabledTools(['readSpreadsheet', 'readDocument', 'writeSpreadsheet']),
    ).toEqual(['readSpreadsheet', 'writeSpreadsheet']);
  });

  it('optionalToolGroupsFromNames requires the full office pack', () => {
    // 仅部分办公工具不足以算作「办公」能力包已启用
    expect(
      optionalToolGroupsFromNames(['readSpreadsheet', 'writeSpreadsheet']),
    ).toEqual([]);
    // 办公包全部工具齐全才识别为已启用
    expect(optionalToolGroupsFromNames([...OFFICE_TOOL_NAMES])).toEqual([
      'office',
    ]);
  });

  it('keeps pre-editPresentation office configs enabled', () => {
    const legacy = OFFICE_TOOL_NAMES.filter((name) => name !== 'editPresentation');
    expect(optionalToolGroupsFromNames(legacy)).toContain('office');
  });

  it('keeps the saved office group enabled without rewriting old tool lists', () => {
    const legacy = OFFICE_TOOL_NAMES.filter(name => !['editWord', 'renderOfficeDocument', 'editPresentation'].includes(name));
    const original = [...legacy];
    expect(optionalToolGroupsFromNames(legacy)).toContain('office');
    expect(legacy).toEqual(original);
  });

  it('optionalToolNamesForGroups expands office pack to all tools', () => {
    expect(optionalToolNamesForGroups(['office'])).toEqual([
      ...OFFICE_TOOL_NAMES,
    ]);
  });
});
