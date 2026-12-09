import { Response, NextFunction } from 'express';
import { AuthRequest } from './auth.middleware';
import { userDAO } from '../dao/user.dao';
import { ForbiddenError, UnauthorizedError } from '../utils/errors';

/** Restrict route to users with user_type = admin (run after authenticate). */
export const requireAdmin = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.user?.userId) {
      throw new UnauthorizedError('Authentication required');
    }
    const user = await userDAO.findById(req.user.userId);
    if (!user || user.user_type !== 'admin') {
      throw new ForbiddenError('Admin access required');
    }
    next();
  } catch (error) {
    next(error);
  }
};