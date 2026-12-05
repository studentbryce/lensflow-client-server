import { createUserSupabaseClient } from '../config/supabaseUser.js';
import { beginWebsiteMediaUpload,finalizeWebsiteMediaUpload } from '../services/websiteR2MediaService.js';
import {importPortfolioDraft} from '../services/portfolioR2MediaService.js';
import {getBusinessBranding,saveBusinessBranding} from '../services/businessR2MediaService.js';
import { createWebsiteHandler } from './photographerWebsiteHandler.js';
import {
  getWebsite, saveWebsite, listPortfolio, portfolioOptions,
  createPortfolio, updatePortfolio, deletePortfolio, reorderPortfolio,
} from '../services/photographerWebsiteService.js';

// Generic wrapper to create handlers for photographer website operations
const wrap = (fn, options) => createWebsiteHandler(fn, createUserSupabaseClient, options);

// Controller functions for photographer website operations
export const getWebsiteHandler = wrap(getWebsite);
export const saveWebsiteHandler = wrap(saveWebsite, { mode: 'body' });
export const listPortfolioHandler = wrap(listPortfolio);
export const portfolioOptionsHandler = wrap(portfolioOptions);
export const createPortfolioHandler = wrap(createPortfolio, { status: 201, mode: 'body' });
export const updatePortfolioHandler = wrap(updatePortfolio, { mode: 'itemBody' });
export const deletePortfolioHandler = wrap(deletePortfolio, { mode: 'item' });
export const reorderPortfolioHandler = wrap(reorderPortfolio, { mode: 'body' });

export const beginWebsiteMediaUploadHandler=wrap(beginWebsiteMediaUpload,{mode:'body'});
export const finalizeWebsiteMediaUploadHandler=wrap(finalizeWebsiteMediaUpload,{mode:'item'});

export const importPortfolioDraftHandler=wrap(importPortfolioDraft,{mode:'body'});

export const getBusinessBrandingHandler=wrap(getBusinessBranding);
export const saveBusinessBrandingHandler=wrap(saveBusinessBranding,{mode:'body'});
