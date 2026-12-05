import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateNoteDto, CreatePersonalTaskDto, ListNotesQueryDto, PermanentDeleteNoteQueryDto,
  UpdateNoteDto, UpdatePersonalTaskDto,
} from './notes.dto';

describe('Notes DTO validation', () => {
  it('trims and accepts valid notes at the configured length limits', async () => {
    const dto = plainToInstance(CreateNoteDto, {
      title: ` ${'t'.repeat(120)} `,
      body: ` ${'b'.repeat(20000)} `,
    });
    expect(dto.title).toHaveLength(120);
    expect(dto.body).toHaveLength(20000);
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('rejects empty or oversized note fields', async () => {
    const dto = plainToInstance(CreateNoteDto, { title: '  ', body: 'x'.repeat(20001) });
    const errors = await validate(dto);
    expect(errors.map(({ property }) => property).sort()).toEqual(['body', 'title']);
  });

  it('limits search text length', async () => {
    const dto = plainToInstance(ListNotesQueryDto, { search: 'x'.repeat(201) });
    expect((await validate(dto)).map(({ property }) => property)).toContain('search');
  });

  it('accepts stable task urgency values and rejects unknown urgency', async () => {
    const create = plainToInstance(CreatePersonalTaskDto, { title: 'Review', urgency: 'HIGH' });
    const update = plainToInstance(UpdatePersonalTaskDto, { urgency: 'NORMAL' });
    const invalid = plainToInstance(UpdatePersonalTaskDto, { urgency: 'URGENT' });
    await expect(validate(create)).resolves.toHaveLength(0);
    await expect(validate(update)).resolves.toHaveLength(0);
    expect((await validate(invalid)).map(({ property }) => property)).toContain('urgency');
  });

  it('validates explicit note state filters and parses boolean query values', async () => {
    const query = plainToInstance(ListNotesQueryDto, { trash: 'true', search: ' title ' });
    expect(query.trash).toBe(true);
    expect(query.search).toBe('title');
    await expect(validate(query)).resolves.toHaveLength(0);
    const invalid = plainToInstance(ListNotesQueryDto, { archived: 'sometimes' });
    expect((await validate(invalid)).map(({ property }) => property)).toContain('archived');
  });

  it('allows restore via deletedAt null but rejects client-set trash timestamps', async () => {
    const restore = plainToInstance(UpdateNoteDto, { deletedAt: null });
    const invalidUpdate = plainToInstance(UpdateNoteDto, { deletedAt: '2026-12-04T10:00:00.000Z' });
    const invalidCreate = plainToInstance(CreateNoteDto, {
      title: 'Note', body: 'Body', deletedAt: '2026-12-04T10:00:00.000Z',
    });
    await expect(validate(restore)).resolves.toHaveLength(0);
    expect((await validate(invalidUpdate)).map(({ property }) => property)).toContain('deletedAt');
    expect((await validate(invalidCreate)).map(({ property }) => property)).toContain('deletedAt');
  });

  it('parses the permanent-delete query flag strictly', async () => {
    const permanent = plainToInstance(PermanentDeleteNoteQueryDto, { permanent: 'true' });
    expect(permanent.permanent).toBe(true);
    await expect(validate(permanent)).resolves.toHaveLength(0);
    const invalid = plainToInstance(PermanentDeleteNoteQueryDto, { permanent: 'yes' });
    expect((await validate(invalid)).map(({ property }) => property)).toContain('permanent');
  });
});
