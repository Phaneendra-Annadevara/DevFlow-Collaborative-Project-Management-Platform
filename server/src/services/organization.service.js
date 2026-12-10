import { prisma } from '../config/database.js';
import { AppError } from '../utils/app-error.js';
import { DEFAULT_SAFE_SETTINGS, SAFE_SETTING_KEYS } from '../validators/organization.validator.js';

export const ALLOWED_ORGANIZATION_UPDATE_ROLES = Object.freeze(['OWNER', 'ADMIN']);
const ALLOWED_ROLE_SET = new Set(ALLOWED_ORGANIZATION_UPDATE_ROLES);

function pickSafeSettings(rawSettings) {
  const source =
    rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings) ? rawSettings : {};
  const normalized = { ...DEFAULT_SAFE_SETTINGS };

  for (const key of SAFE_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) {
      normalized[key] = source[key];
    }
  }

  return normalized;
}

function formatOrganization(organization, role) {
  return {
    id: organization.id,
    name: organization.name,
    slug: organization.slug,
    settings: pickSafeSettings(organization.settings),
    role,
    createdAt: organization.createdAt,
    updatedAt: organization.updatedAt
  };
}

function buildTenantScopedOrgSelect(userId) {
  return {
    id: true,
    name: true,
    slug: true,
    settings: true,
    createdAt: true,
    updatedAt: true,
    memberships: {
      where: { userId },
      select: { role: true }
    }
  };
}

/**
 * Create an organization service bound to a Prisma client instance.
 * @param {import('@prisma/client').PrismaClient} [prismaClient]
 */
export function createOrganizationService(prismaClient = prisma) {
  /**
   * Retrieve an organization for a verified tenant member.
   * Returns 404 for both missing records and cross-tenant access attempts to prevent existence leaks.
   */
  async function getOrganization({ organizationId, userId }) {
    const organization = await prismaClient.organization.findFirst({
      where: {
        id: organizationId,
        memberships: { some: { userId } }
      },
      select: buildTenantScopedOrgSelect(userId)
    });

    if (!organization || organization.memberships.length === 0) {
      throw new AppError('Organization not found', 404);
    }

    return formatOrganization(organization, organization.memberships[0].role);
  }

  /**
   * Update organization name and/or safe settings within a Prisma transaction.
   * Only OWNER or ADMIN members of the target organization are permitted.
   */
  async function updateOrganization({ organizationId, userId, payload }) {
    return prismaClient.$transaction(async (tx) => {
      const existing = await tx.organization.findFirst({
        where: {
          id: organizationId,
          memberships: { some: { userId } }
        },
        select: buildTenantScopedOrgSelect(userId)
      });

      if (!existing || existing.memberships.length === 0) {
        throw new AppError('Organization not found', 404);
      }

      const actorRole = existing.memberships[0].role;
      if (!ALLOWED_ROLE_SET.has(actorRole)) {
        throw new AppError('Only organization OWNER or ADMIN can update organization settings', 403);
      }

      const currentSettings = pickSafeSettings(existing.settings);
      const nextSettings =
        payload.settings !== undefined
          ? pickSafeSettings({ ...currentSettings, ...payload.settings })
          : currentSettings;

      const updateData = {};
      const updatedFields = [];
      const previousSnapshot = {};
      const currentSnapshot = {};

      if (payload.name !== undefined) {
        updateData.name = payload.name;
        updatedFields.push('name');
        previousSnapshot.name = existing.name;
        currentSnapshot.name = payload.name;
      }

      if (payload.settings !== undefined) {
        updateData.settings = nextSettings;
        updatedFields.push('settings');
        previousSnapshot.settings = {};
        currentSnapshot.settings = {};
        for (const key of SAFE_SETTING_KEYS) {
          if (Object.prototype.hasOwnProperty.call(payload.settings, key)) {
            previousSnapshot.settings[key] = currentSettings[key];
            currentSnapshot.settings[key] = nextSettings[key];
          }
        }
      }

      const updated = await tx.organization.update({
        where: {
          id: organizationId,
          memberships: {
            some: {
              userId,
              role: { in: ALLOWED_ORGANIZATION_UPDATE_ROLES }
            }
          }
        },
        data: updateData,
        select: {
          id: true,
          name: true,
          slug: true,
          settings: true,
          createdAt: true,
          updatedAt: true
        }
      });

      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: userId,
          action: 'ORGANIZATION_UPDATED',
          metadata: {
            updatedFields,
            previous: previousSnapshot,
            current: currentSnapshot
          }
        }
      });

      return formatOrganization(updated, actorRole);
    });
  }

  return {
    getOrganization,
    updateOrganization
  };
}

export const organizationService = createOrganizationService();
