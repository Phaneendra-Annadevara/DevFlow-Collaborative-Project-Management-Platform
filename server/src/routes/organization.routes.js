import { Router } from 'express';
import { createOrganizationController } from '../controllers/organization.controller.js';
import { createOrganizationService } from '../services/organization.service.js';
import { authenticate } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import {
  organizationIdParamSchema,
  updateOrganizationSchema
} from '../validators/organization.validator.js';

/**
 * Create organization routes with optional dependency injection for testing.
 */
export function createOrganizationRouter(options = {}) {
  const service = options.organizationService || createOrganizationService(options.prisma);
  const controller = createOrganizationController(service);
  const router = Router();

  router.use(authenticate);

  router.get(
    '/:organizationId',
    validate({ params: organizationIdParamSchema }),
    controller.getOrganization
  );

  router.patch(
    '/:organizationId',
    validate({ params: organizationIdParamSchema, body: updateOrganizationSchema }),
    controller.updateOrganization
  );

  return router;
}

export default createOrganizationRouter();
