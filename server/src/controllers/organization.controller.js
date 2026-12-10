import { organizationService as defaultOrganizationService } from '../services/organization.service.js';

/**
 * Create organization HTTP controller handlers.
 * @param {{ getOrganization: Function, updateOrganization: Function }} [service]
 */
export function createOrganizationController(service = defaultOrganizationService) {
  async function getOrganization(req, res, next) {
    try {
      const { organizationId } = req.validatedParams;
      const organization = await service.getOrganization({
        organizationId,
        userId: req.user.id
      });

      return res.status(200).json({
        success: true,
        message: 'Organization fetched successfully',
        data: { organization }
      });
    } catch (err) {
      return next(err);
    }
  }

  async function updateOrganization(req, res, next) {
    try {
      const { organizationId } = req.validatedParams;
      const organization = await service.updateOrganization({
        organizationId,
        userId: req.user.id,
        payload: req.validatedBody
      });

      return res.status(200).json({
        success: true,
        message: 'Organization updated successfully',
        data: { organization }
      });
    } catch (err) {
      return next(err);
    }
  }

  return {
    getOrganization,
    updateOrganization
  };
}

export const organizationController = createOrganizationController();
