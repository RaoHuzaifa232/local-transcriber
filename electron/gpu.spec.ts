import { describe, expect, it } from 'vitest';
import { parseSmiLine } from './gpu';

describe('parseSmiLine', () => {
  it('reads used and total memory from nvidia-smi CSV', () => {
    expect(parseSmiLine('1741, 8151')).toEqual({ usedMiB: 1741, totalMiB: 8151 });
  });

  it('ignores lines it cannot read', () => {
    expect(parseSmiLine('[N/A], 8151')).toBeNull();
    expect(parseSmiLine('')).toBeNull();
  });
});
