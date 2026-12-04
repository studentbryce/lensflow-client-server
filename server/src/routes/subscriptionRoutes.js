import { Router } from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';
import { createUserSupabaseClient } from '../config/supabaseUser.js';
import * as service from '../services/subscriptionService.js';

const handler = (action,status=200) => async (req,res,next) => {
  res.set('Cache-Control','no-store');
  try {
    const data=await action(createUserSupabaseClient(req.accessToken),req);
    return res.status(status).json({success:true,data});
  } catch(error) {
    if (error instanceof service.SubscriptionError) return res.status(error.status).json({success:false,error:{code:error.code,message:error.message}});
    return next(error);
  }
};
export const subscriptionRoutes=Router();
subscriptionRoutes.use(requireAuth);
subscriptionRoutes.get('/',handler(service.getEntitlements));
subscriptionRoutes.get('/usage',handler(service.getUsage));
subscriptionRoutes.post('/redeem',handler((db,req)=>service.redeemInvitation(db,req.body)));

export const administratorRoutes=Router();
administratorRoutes.use(requireAuth);
administratorRoutes.get('/me',handler(service.getAdminIdentity));
administratorRoutes.get('/plans',handler(service.getPlans));
administratorRoutes.get('/photographers',handler((db,req)=>service.listAdmin(db,'photographers',req.query)));
administratorRoutes.get('/photographers/:id/usage',handler((db,req)=>service.getPhotographerUsage(db,req.params.id)));
administratorRoutes.put('/photographers/:id/subscription',handler((db,req)=>service.changeAssignment(db,req.params.id,req.body)));
administratorRoutes.post('/photographers/:id/subscription/revoke',handler((db,req)=>service.changeAssignment(db,req.params.id,req.body,true)));
administratorRoutes.get('/invitations',handler((db,req)=>service.listAdmin(db,'invitations',req.query)));
administratorRoutes.post('/invitations',handler((db,req)=>service.createInvitation(db,req.body),201));
administratorRoutes.post('/invitations/:id/revoke',handler((db,req)=>service.revokeInvitation(db,req.params.id,req.body)));
administratorRoutes.get('/activity',handler((db,req)=>service.listAdmin(db,'activity',req.query)));
