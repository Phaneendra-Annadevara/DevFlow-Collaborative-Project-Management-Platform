import { z } from 'zod';

export const SAFE_SETTING_KEYS = [
  'description',
  'timezone',
  'defaultProjectVisibility',
  'defaultTaskPriority',
  'allowMemberProjectCreate',
  'allowMemberInvites',
  'requireTaskDueDate'
];

export const DEFAULT_SAFE_SETTINGS = Object.freeze({
  description: null,
  timezone: 'UTC',
  defaultProjectVisibility: 'ORGANIZATION',
  defaultTaskPriority: 'MEDIUM',
  allowMemberProjectCreate: true,
  allowMemberInvites: false,
  requireTaskDueDate: false
});

function isValidTimeZone(value) {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const organizationIdParamSchema = z.object({
  organizationId: z.string().uuid('organizationId must be a valid UUID')
});

export const safeOrganizationSettingsSchema = z
  .object({
    description: z
      .string({ invalid_type_error: 'description must be a string or null' })
      .trim()
      .max(500, 'description must be at most 500 characters')
      .nullable()
      .optional(),
    timezone: z
      .string({ invalid_type_error: 'timezone must be a valid IANA time zone string' })
      .trim()
      .min(1, 'timezone cannot be empty')
      .max(64, 'timezone must be at most 64 characters')
      .refine(isValidTimeZone, 'timezone must be a valid IANA time zone')
      .optional(),
    defaultProjectVisibility: z
      .enum(['PRIVATE', 'ORGANIZATION'], {
        errorMap: () => ({ message: 'defaultProjectVisibility must be PRIVATE or ORGANIZATION' })
      })
      .optional(),
    defaultTaskPriority: z
      .enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT'], {
        errorMap: () => ({ message: 'defaultTaskPriority must be LOW, MEDIUM, HIGH, or URGENT' })
      })
      .optional(),
    allowMemberProjectCreate: z
      .boolean({ invalid_type_error: 'allowMemberProjectCreate must be a boolean' })
      .optional(),
    allowMemberInvites: z
      .boolean({ invalid_type_error: 'allowMemberInvites must be a boolean' })
      .optional(),
    requireTaskDueDate: z
      .boolean({ invalid_type_error: 'requireTaskDueDate must be a boolean' })
      .optional()
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'settings must include at least one safe setting to update'
  });

export const updateOrganizationSchema = z
  .object({
    name: z
      .string({ invalid_type_error: 'name must be a string' })
      .trim()
      .min(2, 'name must be at least 2 characters')
      .max(100, 'name must be at most 100 characters')
      .refine((val) => !/[\r\n\0]/.test(val), 'name cannot contain control characters')
      .optional(),
    settings: safeOrganizationSettingsSchema.optional()
  })
  .strict()
  .refine((data) => data.name !== undefined || data.settings !== undefined, {
    message: 'At least one updatable field (name or settings) must be provided'
  });
