import { validate } from 'class-validator';
import {
  ChangePasswordDto,
  GoogleSignInDto,
  LoginDto,
  RegisterDto,
  ResetPasswordCodeDto,
  ResetPasswordDto,
} from './dto';

function registration(password: string): RegisterDto {
  return Object.assign(new RegisterDto(), {
    email: 'person@example.com',
    name: 'Person Example',
    password,
  });
}

describe('registration password validation', () => {
  it.each([
    ['Abc1!xy', false],
    ['Abc1!xyz', true],
    ['abc1!x', false],
    ['ABC1!X', false],
    ['Abcdef!', false],
    ['Abc1!x', false],
    ['Ab1!', false],
  ])('validates %s as %s', async (password, valid) => {
    const errors = await validate(registration(password));
    const passwordErrors = errors.filter((error) => error.property === 'password');
    expect(passwordErrors.length === 0).toBe(valid);
  });

  it.each([
    ['Abc1!xy', false],
    ['Abc1!xyz', true],
  ])('requires at least eight characters for password reset and change (%s)', async (password, valid) => {
    const reset = Object.assign(new ResetPasswordDto(), {
      token: 'a'.repeat(32),
      password,
    });
    const resetByCode = Object.assign(new ResetPasswordCodeDto(), {
      email: 'person@example.com',
      code: '123456',
      password,
    });
    const change = Object.assign(new ChangePasswordDto(), {
      currentPassword: 'current',
      newPassword: password,
    });

    const passwordErrors = await Promise.all([
      validate(reset),
      validate(resetByCode),
      validate(change),
    ]);

    for (const errors of passwordErrors) {
      expect(errors.some(error => ['password', 'newPassword'].includes(error.property))).toBe(!valid);
    }
  });

  describe('Google sign-in DTO validation', () => {
    it('accepts a bounded ID token and rejects empty or oversized values', async () => {
      const valid = Object.assign(new GoogleSignInDto(), {
        idToken: 'a'.repeat(100),
        accountType: 'BUSINESS',
        workspaceName: 'A workspace',
        referralCode: 'AMB123ABC',
      });
      const empty = Object.assign(new GoogleSignInDto(), { idToken: '' });
      const oversized = Object.assign(new GoogleSignInDto(), { idToken: 'a'.repeat(8193) });
      const invalidAccountType = Object.assign(new GoogleSignInDto(), {
        idToken: 'token',
        accountType: 'ADMIN',
      });
      const invalidReferralCode = Object.assign(new GoogleSignInDto(), {
        idToken: 'token',
        referralCode: 'not valid',
      });

      await expect(validate(valid)).resolves.toHaveLength(0);
      await expect(validate(empty)).resolves.not.toHaveLength(0);
      await expect(validate(oversized)).resolves.not.toHaveLength(0);
      await expect(validate(invalidAccountType)).resolves.not.toHaveLength(0);
      await expect(validate(invalidReferralCode)).resolves.not.toHaveLength(0);
    });
  });

  it('continues to accept shorter existing passwords at login', async () => {
    const login = Object.assign(new LoginDto(), {
      email: 'person@example.com',
      password: 'short',
    });

    await expect(validate(login)).resolves.toHaveLength(0);
  });
});
