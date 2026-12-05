import { Router } from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';
import { getBusinessBrandingHandler,saveBusinessBrandingHandler,importPortfolioDraftHandler,beginWebsiteMediaUploadHandler,finalizeWebsiteMediaUploadHandler,getWebsiteHandler,saveWebsiteHandler,listPortfolioHandler,portfolioOptionsHandler,createPortfolioHandler,updatePortfolioHandler,deletePortfolioHandler,reorderPortfolioHandler } from '../controllers/photographerWebsiteController.js';

// Router for photographer website-related routes
const router=Router();

// Apply authentication middleware to all photographer website routes
router.use(requireAuth);
router.get('/',getWebsiteHandler);router.put('/',saveWebsiteHandler);
router.get('/branding',getBusinessBrandingHandler);router.put('/branding',saveBusinessBrandingHandler);
router.post('/r2-uploads',beginWebsiteMediaUploadHandler);
router.post('/r2-uploads/:id/finalize',finalizeWebsiteMediaUploadHandler);
router.get('/portfolio',listPortfolioHandler);router.get('/portfolio/options',portfolioOptionsHandler);
router.post('/portfolio/import-draft',importPortfolioDraftHandler);
router.post('/portfolio',createPortfolioHandler);router.put('/portfolio/order',reorderPortfolioHandler);
router.patch('/portfolio/:id',updatePortfolioHandler);router.delete('/portfolio/:id',deletePortfolioHandler);
export default router;
