import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateWorkspaceNoteDto, CreateWorkspaceTaskDto, ListWorkspaceNotesQueryDto,
  PermanentDeleteWorkspaceNoteQueryDto, UpdateWorkspaceNoteDto, UpdateWorkspaceTaskDto,
} from './productivity.dto';

describe('Workspace productivity DTO validation', () => {
  it('accepts stable task urgency values and rejects unknown values', async () => {
    const create = plainToInstance(CreateWorkspaceTaskDto, { title: 'Review', urgency: 'HIGH' });
    const update = plainToInstance(UpdateWorkspaceTaskDto, { urgency: 'NORMAL' });
    const invalid = plainToInstance(UpdateWorkspaceTaskDto, { urgency: 'URGENT' });
    await expect(validate(create)).resolves.toHaveLength(0);
    await expect(validate(update)).resolves.toHaveLength(0);
    expect((await validate(invalid)).map(({ property }) => property)).toContain('urgency');
  });

  it('validates explicit note state filter query values', async () => {
    const query = plainToInstance(ListWorkspaceNotesQueryDto, { archived: 'true' });
    expect(query.archived).toBe(true);
    await expect(validate(query)).resolves.toHaveLength(0);
    const invalid = plainToInstance(ListWorkspaceNotesQueryDto, { trash: 'yes' });
    expect((await validate(invalid)).map(({ property }) => property)).toContain('trash');
  });

  it('allows deletedAt null for restore and rejects client-set trash timestamps', async () => {
    const restore = plainToInstance(UpdateWorkspaceNoteDto, { deletedAt: null });
    const invalidUpdate = plainToInstance(UpdateWorkspaceNoteDto, { deletedAt: '2026-12-04T10:00:00.000Z' });
    const invalidCreate = plainToInstance(CreateWorkspaceNoteDto, {
      title: 'Note', body: 'Body', deletedAt: '2026-12-04T10:00:00.000Z',
    });
    await expect(validate(restore)).resolves.toHaveLength(0);
    expect((await validate(invalidUpdate)).map(({ property }) => property)).toContain('deletedAt');
    expect((await validate(invalidCreate)).map(({ property }) => property)).toContain('deletedAt');
  });

  it('parses the workspace permanent-delete query flag', async () => {
    const permanent = plainToInstance(PermanentDeleteWorkspaceNoteQueryDto, { permanent: 'true' });
    expect(permanent.permanent).toBe(true);
    await expect(validate(permanent)).resolves.toHaveLength(0);
  });
});
