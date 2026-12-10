import { validate } from 'class-validator';
import { ScannerAnalyzeDto } from './scanner.dto';

describe('ScannerAnalyzeDto', () => {
  it('accepts a non-empty bounded OCR string', async () => {
    const dto = Object.assign(new ScannerAnalyzeDto(), { text: 'Recognized text' });
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it.each(['', ' \n ', 'x'.repeat(20_001)])('rejects invalid OCR text', async (text) => {
    const dto = Object.assign(new ScannerAnalyzeDto(), { text });
    await expect(validate(dto)).resolves.not.toHaveLength(0);
  });
});
