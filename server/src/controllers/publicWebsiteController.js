import {readPublicWebsiteImage} from '../services/publicR2WebsiteMedia.js';
import { createPublicSupabaseClient } from '../config/supabasePublic.js';
import { PublicWebsiteError, listPublicPhotographers, loadPublicWebsite } from '../services/publicWebsiteService.js';

// Generic error response handler for public website operations
function handle(error, res, next) {
  if (error instanceof PublicWebsiteError) {
    return res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
  }
  return next(error);
}

// Controller function to get the list of public photographers
export async function getPublicPhotographers(req, res, next) {
  try {
    const data = await listPublicPhotographers(createPublicSupabaseClient());
    return res.json({ success: true, data });
  } catch (error) { return handle(error, res, next); }
}

// Controller function to get the public website for a specific photographer
export async function getPublicWebsite(req, res, next) {
  try {
    res.set('Cache-Control','private, no-store');
    const data = await loadPublicWebsite(createPublicSupabaseClient(), req.params.slug);
    return res.json({ success: true, data });
  } catch (error) { return handle(error, res, next); }
}

// Binary response avoids Express's implicit ETag/304 handling. Revalidate
// eligibility for every request; never redirect visitors to the R2 origin.
export async function getPublicWebsiteImage(req,res){
 res.set({'Cache-Control':'private, no-store','CDN-Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 try{
  const result=await readPublicWebsiteImage(req.params.slug,req.params.publicationId);
  if(!result)return res.status(404).end();
  res.set({'Content-Type':'image/webp','Content-Length':String(result.bytes.length)});
  return res.status(200).end(req.method==='HEAD'?undefined:result.bytes);
 }catch{return res.status(503).end();}
}
