import 'reflect-metadata';

jest.mock('@nestjs/common', () => {
  const GUARDS_METADATA = '__guards__';
  const METHOD_METADATA = 'method';
  const PATH_METADATA = 'path';
  const parameterDecorator = () => () => undefined;
  const methodDecorator = (method: string, path: string) => (
    _target: object,
    _key: string | symbol,
    descriptor: PropertyDescriptor,
  ) => {
    Reflect.defineMetadata(PATH_METADATA, path, descriptor.value);
    Reflect.defineMetadata(METHOD_METADATA, method, descriptor.value);
  };
  return {
    Body: parameterDecorator,
    Controller: (path: string) => (target: object) => Reflect.defineMetadata(PATH_METADATA, path, target),
    Delete: (path: string) => methodDecorator('DELETE', path),
    Get: (path: string) => methodDecorator('GET', path),
    HttpCode: parameterDecorator,
    HttpStatus: { CREATED: 201, NO_CONTENT: 204 },
    Param: parameterDecorator,
    ParseUUIDPipe: class {},
    Patch: (path: string) => methodDecorator('PATCH', path),
    Post: (path: string) => methodDecorator('POST', path),
    Req: parameterDecorator,
    Res: parameterDecorator,
    UploadedFile: parameterDecorator,
    UseGuards: (...guards: unknown[]) => (
      target: object,
      _key?: string | symbol,
      descriptor?: PropertyDescriptor,
    ) => Reflect.defineMetadata(GUARDS_METADATA, guards, descriptor?.value ?? target),
    UseInterceptors: parameterDecorator,
  };
});
jest.mock('@nestjs/throttler', () => ({ Throttle: () => () => undefined }));
jest.mock('../auth/session.guard', () => ({ SessionGuard: class SessionGuard {} }));
jest.mock('../storage/temp-upload.interceptor', () => ({ TempUploadInterceptor: () => () => undefined }));
jest.mock('./workspace-forms.dto', () => ({
  CreateWorkspaceFormDto: class {},
  SubmitWorkspaceFormDto: class {},
  UpdateWorkspaceFormDto: class {},
}));
jest.mock('./workspace-forms.service', () => ({ WorkspaceFormsService: class WorkspaceFormsService {} }));

import { PublicWorkspaceFormsController } from './workspace-forms.controller';

describe('PublicWorkspaceFormsController routing', () => {
  const prototype = PublicWorkspaceFormsController.prototype;
  const PATH_METADATA = 'path';
  const METHOD_METADATA = 'method';
  const GUARDS_METADATA = '__guards__';

  it('exposes retrieval and submission at the public API paths', () => {
    expect(Reflect.getMetadata(PATH_METADATA, PublicWorkspaceFormsController)).toBe('public-forms');
    expect(Reflect.getMetadata(PATH_METADATA, prototype.get)).toBe(':token');
    expect(Reflect.getMetadata(METHOD_METADATA, prototype.get)).toBe('GET');
    expect(Reflect.getMetadata(PATH_METADATA, prototype.submit)).toBe(':token/responses');
    expect(Reflect.getMetadata(METHOD_METADATA, prototype.submit)).toBe('POST');
  });

  it('does not require a workspace session for public retrieval or submission', () => {
    const guards = [
      ...(Reflect.getMetadata(GUARDS_METADATA, PublicWorkspaceFormsController) ?? []),
      ...(Reflect.getMetadata(GUARDS_METADATA, prototype.get) ?? []),
      ...(Reflect.getMetadata(GUARDS_METADATA, prototype.submit) ?? []),
    ];

    expect(guards).toHaveLength(0);
  });
});
