import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PersonalDocumentType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreatePersonalDocumentDto,
  SignPersonalAgreementDto,
  SubmitPersonalFormDto,
  UpdatePersonalDocumentDto,
} from './documents.dto';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_JSON_BYTES = 64 * 1024;
const MAX_QUESTIONS = 50;
const MAX_CHOICES = 30;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

type JsonRecord = Record<string, unknown>;

@Injectable()
export class DocumentsService {
  constructor(private readonly prisma: PrismaService) {}

  private badRequest(message: string): never {
    throw new BadRequestException(message);
  }

  private assertObject(value: unknown, label: string): asserts value is JsonRecord {
    if (!value || typeof value !== 'object' || Array.isArray(value)) this.badRequest(`${label} must be an object`);
  }

  private assertKeys(value: JsonRecord, allowed: string[], label: string) {
    const unexpected = Object.keys(value).find((key) => !allowed.includes(key));
    if (unexpected) this.badRequest(`${label} contains an unsupported field`);
  }

  private assertString(value: unknown, label: string, min: number, max: number) {
    if (typeof value !== 'string' || value.length < min || value.length > max || !value.trim()) {
      this.badRequest(`${label} must be a non-empty string of at most ${max} characters`);
    }
  }

  private assertJsonSize(value: unknown, label: string) {
    try {
      if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_JSON_BYTES) {
        this.badRequest(`${label} must not exceed 64 KB`);
      }
    } catch {
      this.badRequest(`${label} is invalid`);
    }
  }

  private validateContent(
    type: PersonalDocumentType,
    value: unknown,
    requireComplete = false,
  ): Prisma.InputJsonValue {
    this.assertObject(value, 'content');
    let clean: JsonRecord;
    if (type === PersonalDocumentType.FORM) {
      this.assertKeys(value, ['questions'], 'content');
      const sourceQuestions = value.questions ?? [];
      if (!Array.isArray(sourceQuestions) || sourceQuestions.length > MAX_QUESTIONS) {
        this.badRequest(`A form must contain at most ${MAX_QUESTIONS} questions`);
      }
      if (requireComplete && sourceQuestions.length === 0) this.badRequest('A published form needs at least one question');
      const ids = new Set<string>();
      const questions = sourceQuestions.map((question: unknown, index: number) => {
        this.assertObject(question, `questions[${index}]`);
        this.assertKeys(question, ['id', 'prompt', 'type', 'required', 'choices'], `questions[${index}]`);
        this.assertString(question.id, `questions[${index}].id`, 1, 80);
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(question.id as string)) {
          this.badRequest(`questions[${index}].id contains unsupported characters`);
        }
        const prompt = question.prompt ?? '';
        if (typeof prompt !== 'string' || prompt.length > 500) {
          this.badRequest(`questions[${index}].prompt must be at most 500 characters`);
        }
        if (requireComplete && !prompt.trim()) this.badRequest(`questions[${index}].prompt is required before publishing`);
        if (ids.has(question.id as string)) this.badRequest('Question IDs must be unique');
        ids.add(question.id as string);
        if (!['SHORT_ANSWER', 'PARAGRAPH', 'MULTIPLE_CHOICE', 'CHECKBOXES', 'EMAIL', 'NUMBER'].includes(String(question.type))) {
          this.badRequest(`questions[${index}].type is invalid`);
        }
        if (typeof question.required !== 'boolean') this.badRequest(`questions[${index}].required must be boolean`);
        const isChoice = question.type === 'MULTIPLE_CHOICE' || question.type === 'CHECKBOXES';
        if (isChoice) {
          const sourceChoices = question.choices ?? [];
          if (!Array.isArray(sourceChoices) || sourceChoices.length > MAX_CHOICES
            || (requireComplete && sourceChoices.length < 1)) {
            this.badRequest(`questions[${index}] must have between 1 and ${MAX_CHOICES} choices when published`);
          }
          const choices = sourceChoices.map((choice: unknown) => {
            if (typeof choice !== 'string' || choice.length > 200) {
              this.badRequest(`questions[${index}].choices must be strings of at most 200 characters`);
            }
            if (requireComplete && !choice.trim()) this.badRequest('Question choices cannot be blank when published');
            return choice.trim();
          });
          const nonBlankChoices = choices.filter(Boolean);
          if (new Set(nonBlankChoices).size !== nonBlankChoices.length) this.badRequest('Question choices must be unique');
          return {
            id: (question.id as string).trim(),
            prompt: prompt.trim(),
            type: question.type as string,
            required: question.required as boolean,
            choices,
          };
        }
        if (hasOwn(question, 'choices')) this.badRequest(`questions[${index}] cannot have choices for this type`);
        return {
          id: (question.id as string).trim(),
          prompt: prompt.trim(),
          type: question.type as string,
          required: question.required as boolean,
        };
      });
      clean = { questions };
    } else if (type === PersonalDocumentType.AGREEMENT) {
      this.assertKeys(value, ['body', 'agreement'], 'content');
      const body = value.body ?? '';
      if (typeof body !== 'string' || body.length > 30_000) {
        this.badRequest('content.body must be a string of at most 30000 characters');
      }
      if (value.agreement === undefined) {
        if (requireComplete && !body.trim()) this.badRequest('content.body is required before publishing');
        clean = { body: body.trim() };
      } else {
        this.assertObject(value.agreement, 'content.agreement');
        const agreement = value.agreement as JsonRecord;
        this.assertKeys(agreement, [
          'referenceNumber', 'businessName', 'registrationNumber', 'businessType',
          'industry', 'businessAddress', 'representativeName', 'representativePosition',
          'officialEmail', 'officialPhone', 'governingLaw', 'effectiveDate', 'version',
          'activities', 'clauses', 'authorizedRepresentatives', 'history', 'customTerms',
        ], 'content.agreement');
        const textFields: Array<[string, number]> = [
          ['referenceNumber', 80], ['businessName', 160], ['registrationNumber', 80],
          ['businessType', 80], ['industry', 80], ['businessAddress', 500],
          ['representativeName', 120], ['representativePosition', 120],
          ['officialEmail', 320], ['officialPhone', 50], ['governingLaw', 160],
          ['effectiveDate', 10], ['version', 20],
        ];
        const cleanAgreement: JsonRecord = {};
        for (const [field, max] of textFields) {
          const fieldValue = agreement[field] ?? '';
          if (typeof fieldValue !== 'string' || fieldValue.length > max) {
            this.badRequest(`content.agreement.${field} must be a string of at most ${max} characters`);
          }
          cleanAgreement[field] = fieldValue.trim();
        }
        if (requireComplete) {
          const required = ['referenceNumber', 'businessName', 'businessType', 'industry', 'businessAddress', 'representativeName', 'representativePosition', 'officialEmail', 'effectiveDate'];
          if (required.some((field) => !(cleanAgreement[field] as string).trim())) {
            this.badRequest('Complete all required business agreement fields before publishing');
          }
          const email = cleanAgreement.officialEmail as string;
          if (!EMAIL_PATTERN.test(email)) this.badRequest('content.agreement.officialEmail must be a valid email address');
          if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanAgreement.effectiveDate as string)) {
            this.badRequest('content.agreement.effectiveDate must be a valid YYYY-MM-DD date');
          }
        }
        if (agreement.activities !== undefined) {
          if (!Array.isArray(agreement.activities) || agreement.activities.length > 30) {
            this.badRequest('content.agreement.activities is invalid');
          }
          const activities = agreement.activities.map((activity) => {
            if (typeof activity !== 'string' || activity.length > 100) {
              this.badRequest('Agreement activities must be strings of at most 100 characters');
            }
            return activity.trim();
          });
          cleanAgreement.activities = activities.filter(Boolean);
        } else {
          cleanAgreement.activities = [];
        }
        if (agreement.clauses !== undefined) {
          this.assertObject(agreement.clauses, 'content.agreement.clauses');
          const clauses: JsonRecord = {};
          for (const [key, enabled] of Object.entries(agreement.clauses)) {
            if (!/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(key) || typeof enabled !== 'boolean') {
              this.badRequest('content.agreement.clauses is invalid');
            }
            clauses[key] = enabled;
          }
          cleanAgreement.clauses = clauses;
        } else {
          cleanAgreement.clauses = {};
        }
        if (agreement.authorizedRepresentatives !== undefined) {
          if (!Array.isArray(agreement.authorizedRepresentatives) || agreement.authorizedRepresentatives.length > 20) {
            this.badRequest('content.agreement.authorizedRepresentatives must contain at most 20 entries');
          }
          cleanAgreement.authorizedRepresentatives = agreement.authorizedRepresentatives.map((representative, index) => {
            this.assertObject(representative, `content.agreement.authorizedRepresentatives[${index}]`);
            this.assertKeys(representative, ['id', 'name', 'position', 'email'], `content.agreement.authorizedRepresentatives[${index}]`);
            const fields: JsonRecord = {};
            for (const [field, max] of [['id', 80], ['name', 160], ['position', 120], ['email', 320]] as const) {
              const fieldValue = representative[field] ?? '';
              if (typeof fieldValue !== 'string' || fieldValue.length > max) {
                this.badRequest(`content.agreement.authorizedRepresentatives[${index}].${field} is invalid`);
              }
              fields[field] = fieldValue.trim();
            }
            const email = fields.email as string;
            if (email && !EMAIL_PATTERN.test(email)) {
              this.badRequest(`content.agreement.authorizedRepresentatives[${index}].email must be a valid email address`);
            }
            return fields;
          });
        } else {
          cleanAgreement.authorizedRepresentatives = [];
        }
        if (agreement.history !== undefined) {
          if (!Array.isArray(agreement.history) || agreement.history.length > 20) {
            this.badRequest('content.agreement.history must contain at most 20 entries');
          }
          cleanAgreement.history = agreement.history.map((entry, index) => {
            this.assertObject(entry, `content.agreement.history[${index}]`);
            this.assertKeys(entry, ['version', 'updatedAt', 'summary'], `content.agreement.history[${index}]`);
            const { version, updatedAt, summary } = entry;
            if (typeof version !== 'string' || version.length > 20
              || typeof updatedAt !== 'string' || updatedAt.length > 40 || Number.isNaN(Date.parse(updatedAt))
              || typeof summary !== 'string' || summary.length > 200) {
              this.badRequest(`content.agreement.history[${index}] is invalid`);
            }
            return { version, updatedAt, summary };
          });
        } else {
          cleanAgreement.history = [];
        }
        if (agreement.customTerms !== undefined) {
          if (typeof agreement.customTerms !== 'string' || agreement.customTerms.length > 5000) {
            this.badRequest('content.agreement.customTerms must be a string of at most 5000 characters');
          }
          cleanAgreement.customTerms = agreement.customTerms.trim();
        } else {
          cleanAgreement.customTerms = '';
        }
        if (!body.trim() && requireComplete) this.badRequest('Generate the agreement terms before publishing');
        clean = { body: body.trim(), agreement: cleanAgreement as unknown as JsonRecord };
      }
    } else {
      this.assertKeys(value, [
        'businessName', 'customerName', 'customerEmail', 'invoiceNumber',
        'issueDate', 'dueDate', 'currency', 'lineItems', 'note',
      ], 'content');
      const textFields = [
        ['businessName', 160], ['customerName', 160], ['invoiceNumber', 80],
        ['customerEmail', 320], ['issueDate', 10], ['dueDate', 10], ['currency', 3], ['note', 2000],
      ] as const;
      const fields: JsonRecord = {};
      for (const [field, max] of textFields) {
        const fieldValue = value[field] ?? '';
        if (typeof fieldValue !== 'string' || fieldValue.length > max) {
          this.badRequest(`content.${field} must be a string of at most ${max} characters`);
        }
        fields[field] = fieldValue.trim();
      }
      const requiredTextFields = ['businessName', 'customerName', 'customerEmail', 'invoiceNumber', 'issueDate', 'dueDate', 'currency'];
      if (requireComplete && requiredTextFields.some((field) => !(fields[field] as string).trim())) {
        this.badRequest('Complete all required invoice fields before publishing');
      }
      const email = fields.customerEmail as string;
      if (requireComplete && !EMAIL_PATTERN.test(email)) {
        this.badRequest('content.customerEmail must be a valid email address');
      }
      for (const field of ['issueDate', 'dueDate']) {
        const dateValue = fields[field] as string;
        const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(dateValue)
          ? new Date(`${dateValue}T00:00:00Z`)
          : null;
        if (requireComplete
          && (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== dateValue)) {
          this.badRequest(`content.${field} must be a valid YYYY-MM-DD date`);
        }
      }
      fields.currency = (fields.currency as string).toUpperCase();
      const currency = fields.currency as string;
      if (requireComplete && !/^[A-Z]{3}$/.test(currency)) {
        this.badRequest('content.currency must be a three-letter currency code');
      }
      const sourceLineItems = value.lineItems ?? [];
      if (!Array.isArray(sourceLineItems) || sourceLineItems.length > 100
        || (requireComplete && sourceLineItems.length < 1)) {
        this.badRequest('A published invoice must contain between 1 and 100 line items');
      }
      const lineItems = sourceLineItems.map((item: unknown, index: number) => {
        this.assertObject(item, `content.lineItems[${index}]`);
        this.assertKeys(item, ['description', 'quantity', 'unitPrice'], `content.lineItems[${index}]`);
        const description = item.description ?? '';
        if (typeof description !== 'string' || description.length > 500) {
          this.badRequest(`content.lineItems[${index}].description must be a string of at most 500 characters`);
        }
        if (requireComplete && !description.trim()) this.badRequest('Line item descriptions are required before publishing');
        const quantity = item.quantity ?? '';
        const unitPriceInput = item.unitPrice ?? '';
        if (quantity !== '' && (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0 || quantity > 1_000_000)) {
          this.badRequest(`content.lineItems[${index}].quantity must be a positive number`);
        }
        if (unitPriceInput !== '' && (typeof unitPriceInput !== 'number' || !Number.isFinite(unitPriceInput) || unitPriceInput < 0 || unitPriceInput > 1_000_000_000)) {
          this.badRequest(`content.lineItems[${index}].unitPrice must be a non-negative number`);
        }
        if (requireComplete && (quantity === '' || unitPriceInput === '')) {
          this.badRequest('Line item quantity and unit price are required before publishing');
        }
        const unitPrice = typeof unitPriceInput === 'number' ? Math.round(unitPriceInput * 100) / 100 : '';
        if (typeof quantity === 'number' && typeof unitPrice === 'number') {
          const lineCents = Math.round(Math.round(unitPrice * 100) * quantity);
          if (!Number.isSafeInteger(lineCents)) this.badRequest('Invoice total is too large');
        }
        return {
          description: description.trim(),
          quantity,
          unitPrice,
        };
      });
      const totalCents = lineItems.reduce((sum, item) => {
        if (typeof item.unitPrice !== 'number' || typeof item.quantity !== 'number') return sum;
        return sum + Math.round(Math.round(item.unitPrice * 100) * item.quantity);
      }, 0);
      if (!Number.isSafeInteger(totalCents)) this.badRequest('Invoice total is too large');
      clean = {
        businessName: fields.businessName,
        customerName: fields.customerName,
        customerEmail: email.toLowerCase(),
        invoiceNumber: fields.invoiceNumber,
        issueDate: fields.issueDate,
        dueDate: fields.dueDate,
        currency: fields.currency,
        lineItems,
        note: fields.note,
      };
    }
    this.assertJsonSize(clean, 'content');
    return clean as Prisma.InputJsonValue;
  }

  private createToken() {
    const token = randomBytes(32).toString('base64url');
    return { token, tokenHash: createHash('sha256').update(token).digest('hex') };
  }

  private hashToken(token: string) {
    if (!TOKEN_PATTERN.test(token)) throw new NotFoundException('Document not found');
    return createHash('sha256').update(token).digest('hex');
  }

  private async ownedDocument(ownerId: string, id: string) {
    const document = await this.prisma.personalDocument.findFirst({ where: { id, ownerId } });
    if (!document) throw new NotFoundException('Document not found');
    return document;
  }

  async list(ownerId: string) {
    const documents = await this.prisma.personalDocument.findMany({
      where: { ownerId },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true, type: true, title: true, description: true, content: true,
        published: true, publishedAt: true, revokedAt: true, createdAt: true, updatedAt: true,
        tokenHash: true, _count: { select: { responses: true } },
        shareTokens: { select: { id: true }, take: 1 },
      },
    });
    const agreementIds = documents
      .filter((document) => document.type === PersonalDocumentType.AGREEMENT)
      .map((document) => document.id);
    const signedCounts = agreementIds.length
      ? await this.prisma.personalDocumentResponse.groupBy({
        by: ['documentId'],
        where: { documentId: { in: agreementIds }, signedAt: { not: null } },
        _count: { _all: true },
      })
      : [];
    const signedCountByDocument = new Map(
      signedCounts.map(({ documentId, _count }) => [documentId, _count._all]),
    );
    return documents.map(({ tokenHash, shareTokens, ...document }) => ({
      id: document.id,
      type: document.type,
      title: document.title,
      description: document.description,
      content: document.content,
      published: document.published,
      publishedAt: document.publishedAt,
      shareActive: Boolean((tokenHash || shareTokens.length) && document.published && !document.revokedAt),
      createdAt: document.createdAt,
      updatedAt: document.updatedAt,
      // Agreements count completed signatures; forms count submissions; invoices have no responses.
      responseCount: document.type === PersonalDocumentType.AGREEMENT
        ? signedCountByDocument.get(document.id) ?? 0
        : document.type === PersonalDocumentType.FORM ? document._count.responses : 0,
    }));
  }

  async create(ownerId: string, dto: CreatePersonalDocumentDto) {
    const content = this.validateContent(dto.type, dto.content, dto.published === true);
    const publishedAt = dto.published ? new Date() : null;
    const document = await this.prisma.personalDocument.create({
      data: {
        ownerId, type: dto.type, title: dto.title.trim(),
        description: dto.description?.trim() || null, content,
        published: dto.published ?? false, publishedAt,
      },
      select: {
        id: true, type: true, title: true, description: true, content: true,
        published: true, publishedAt: true, createdAt: true, updatedAt: true,
      },
    });
    return { ...document, shareActive: false, responseCount: 0 };
  }

  async get(ownerId: string, id: string) {
    const document = await this.ownedDocument(ownerId, id);
    const [responseCount, shareTokens] = await Promise.all([
      document.type === PersonalDocumentType.INVOICE ? 0
        : this.prisma.personalDocumentResponse.count({
        where: {
          documentId: id,
          signedAt: document.type === PersonalDocumentType.AGREEMENT ? { not: null } : null,
        },
        }),
      this.prisma.personalDocumentShareToken.findMany({ where: { documentId: id }, select: { id: true }, take: 1 }),
    ]);
    return {
      id: document.id, type: document.type, title: document.title,
      description: document.description, content: document.content,
      published: document.published, publishedAt: document.publishedAt,
      shareActive: Boolean((document.tokenHash || shareTokens.length) && document.published && !document.revokedAt),
      createdAt: document.createdAt, updatedAt: document.updatedAt, responseCount,
    };
  }

  async update(ownerId: string, id: string, dto: UpdatePersonalDocumentDto) {
    const current = await this.ownedDocument(ownerId, id);
    if (!Object.keys(dto).length) this.badRequest('At least one field must be provided');
    if (dto.type !== undefined && dto.type !== current.type) {
      this.badRequest('Document type cannot be changed after creation');
    }
    const data: Prisma.PersonalDocumentUpdateInput = {};
    if (dto.title !== undefined) {
      this.assertString(dto.title, 'title', 1, 160);
      data.title = dto.title.trim();
    }
    if (dto.description !== undefined) {
      if (dto.description !== null && (typeof dto.description !== 'string' || dto.description.length > 1000)) {
        this.badRequest('description must be at most 1000 characters');
      }
      data.description = typeof dto.description === 'string' ? dto.description.trim() || null : null;
    }
    const nextPublished = dto.published ?? current.published;
    if (dto.content !== undefined || dto.published === true) {
      data.content = this.validateContent(current.type, dto.content ?? current.content, nextPublished);
    }
    if (dto.published !== undefined || dto.content !== undefined) {
      // Editing a draft must not race with a concurrent publish and expose incomplete content.
      data.published = nextPublished;
      data.publishedAt = nextPublished ? current.publishedAt ?? new Date() : null;
    }
    await this.prisma.personalDocument.update({
      where: { id }, data,
      select: {
        id: true, type: true, title: true, description: true, content: true,
        published: true, publishedAt: true, createdAt: true, updatedAt: true,
      },
    });
    return this.get(ownerId, id);
  }

  async delete(ownerId: string, id: string) {
    await this.ownedDocument(ownerId, id);
    await this.prisma.personalDocument.delete({ where: { id } });
  }

  async share(ownerId: string, id: string) {
    const document = await this.ownedDocument(ownerId, id);
    this.validateContent(document.type, document.content, true);
    const { token, tokenHash } = this.createToken();
    const publishedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      if (document.tokenHash && document.published && !document.revokedAt) {
        await tx.personalDocumentShareToken.upsert({
          where: { tokenHash: document.tokenHash },
          create: { documentId: id, tokenHash: document.tokenHash },
          update: {},
        });
      }
      const result = await tx.personalDocument.updateMany({
        where: { id, ownerId, updatedAt: document.updatedAt },
        data: {
          tokenHash, revokedAt: null, published: true, publishedAt, updatedAt: publishedAt,
        },
      });
      if (!result.count) this.badRequest('Document changed while publishing; retry the share action');
      await tx.personalDocumentShareToken.create({ data: { documentId: id, tokenHash } });
    });
    return { token };
  }

  async revokeShare(ownerId: string, id: string) {
    await this.ownedDocument(ownerId, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.personalDocumentShareToken.deleteMany({ where: { documentId: id } });
      await tx.personalDocument.update({
        where: { id }, data: { tokenHash: null, revokedAt: new Date(), published: false, publishedAt: null },
      });
    });
  }

  private async publicDocument(token: string) {
    const tokenHash = this.hashToken(token);
    const document = await this.prisma.personalDocument.findFirst({
      where: {
        OR: [{ tokenHash }, { shareTokens: { some: { tokenHash } } }],
        published: true,
        revokedAt: null,
      },
      select: { id: true, type: true, title: true, description: true, content: true },
    });
    if (!document) throw new NotFoundException('Document not found');
    return document;
  }

  async getPublic(token: string) {
    const document = await this.publicDocument(token);
    const content = document.content as JsonRecord;
    let publicContent: JsonRecord = content;
    if (document.type === PersonalDocumentType.INVOICE) {
      let totalCents = 0;
      const lineItems = (content.lineItems as JsonRecord[]).map((item) => {
        const lineCents = Math.round(Math.round(Number(item.unitPrice) * 100) * Number(item.quantity));
        if (!Number.isSafeInteger(lineCents)) throw new NotFoundException('Document not found');
        totalCents += lineCents;
        if (!Number.isSafeInteger(totalCents)) throw new NotFoundException('Document not found');
        return { ...item, total: lineCents / 100 };
      });
      const total = totalCents / 100;
      publicContent = { ...content, lineItems, total };
    }
    return {
      id: document.id, type: document.type, title: document.title,
      description: document.description, content: publicContent,
    };
  }

  async submitForm(token: string, dto: SubmitPersonalFormDto) {
    this.assertString(dto.name, 'name', 1, 120);
    if (!EMAIL_PATTERN.test(dto.email) || dto.email.length > 320) {
      this.badRequest('email must be a valid email address');
    }
    this.assertJsonSize(dto.answers, 'answers');
    this.assertObject(dto.answers, 'answers');
    const document = await this.publicDocument(token);
    if (document.type !== PersonalDocumentType.FORM) throw new NotFoundException('Document not found');
    const questions = (document.content as JsonRecord).questions as JsonRecord[];
    const byId = new Map(questions.map((question) => [question.id as string, question]));
    const answers: JsonRecord = Object.create(null) as JsonRecord;
    for (const key of Object.keys(dto.answers)) {
      const question = byId.get(key);
      if (!question) this.badRequest(`Answer references an unknown question`);
      const answer = dto.answers[key];
      if (question.type === 'SHORT_ANSWER' || question.type === 'PARAGRAPH' || question.type === 'EMAIL') {
      const max = question.type === 'PARAGRAPH' ? 10_000 : question.type === 'EMAIL' ? 320 : 2000;
        if (typeof answer !== 'string' || answer.length > max) this.badRequest('Text answer is invalid or too long');
      const value = answer.trim();
      if (question.type === 'EMAIL' && value && !EMAIL_PATTERN.test(value)) this.badRequest('Email answer is invalid');
      answers[key] = question.type === 'EMAIL' ? value.toLowerCase() : value;
      } else if (question.type === 'NUMBER') {
      if (typeof answer !== 'number' || !Number.isFinite(answer) || Math.abs(answer) > 1_000_000_000_000) {
        this.badRequest('Numeric answer is invalid');
      }
      answers[key] = answer;
      } else if (question.type === 'MULTIPLE_CHOICE') {
        if (typeof answer !== 'string' || !(question.choices as string[]).includes(answer)) {
          this.badRequest('Multiple-choice answer is invalid');
        }
        answers[key] = answer;
      } else {
        if (!Array.isArray(answer) || answer.length > MAX_CHOICES
          || answer.some((choice) => typeof choice !== 'string' || !(question.choices as string[]).includes(choice))
          || new Set(answer).size !== answer.length) {
          this.badRequest('Checkbox answer is invalid');
        }
        answers[key] = answer;
      }
    }
    for (const question of questions) {
      const answer = answers[question.id as string];
      if (question.required && (answer === undefined || answer === '' || (Array.isArray(answer) && answer.length === 0))) {
        this.badRequest(`A required answer is missing`);
      }
    }
    this.assertJsonSize(answers, 'answers');
    return this.prisma.personalDocumentResponse.create({
      data: {
        documentId: document.id,
        respondentName: dto.name.trim(),
        respondentEmail: dto.email.trim().toLowerCase(),
        answers: answers as Prisma.InputJsonValue,
      },
      select: { id: true, submittedAt: true },
    });
  }

  async signAgreement(token: string, dto: SignPersonalAgreementDto, context: { ipAddress?: string; userAgent?: string }) {
    if (!dto.consent) this.badRequest('Explicit consent is required to sign');
    this.assertString(dto.name, 'name', 1, 120);
    if (!EMAIL_PATTERN.test(dto.email) || dto.email.length > 320) {
      this.badRequest('email must be a valid email address');
    }
    const document = await this.publicDocument(token);
    if (document.type !== PersonalDocumentType.AGREEMENT) throw new NotFoundException('Document not found');
    const signedAt = new Date();
    const signature = await this.prisma.personalDocumentResponse.create({
      data: {
        documentId: document.id,
        respondentName: dto.name.trim(),
        respondentEmail: dto.email.trim().toLowerCase(),
        consent: true,
        signedAt,
        signedName: dto.name.trim(),
        ipAddress: context.ipAddress?.slice(0, 64),
        userAgent: context.userAgent?.slice(0, 512),
      },
      select: { id: true, submittedAt: true, signedAt: true },
    });
    return signature;
  }

  async responses(ownerId: string, id: string) {
    const document = await this.ownedDocument(ownerId, id);
    if (document.type === PersonalDocumentType.INVOICE) throw new NotFoundException('Document not found');
    return this.prisma.personalDocumentResponse.findMany({
      where: {
        documentId: id,
        signedAt: document.type === PersonalDocumentType.AGREEMENT ? { not: null } : null,
      },
      orderBy: { submittedAt: 'desc' },
      select: {
        id: true, respondentName: true, respondentEmail: true, answers: true,
        submittedAt: true, signedAt: true, signedName: true, consent: true,
      },
    }).then((responses) => responses.map((response) => document.type === PersonalDocumentType.AGREEMENT
      ? {
        id: response.id,
        name: response.respondentName,
        email: response.respondentEmail,
        submittedAt: response.submittedAt,
        signedAt: response.signedAt,
        signedName: response.signedName,
        consent: response.consent,
      }
      : {
        id: response.id,
        name: response.respondentName,
        email: response.respondentEmail,
        answers: response.answers,
        submittedAt: response.submittedAt,
      }));
  }
}
