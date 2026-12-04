import {openR2Storage} from './r2Storage.js';
import {originalPathIsValid,previewPathForMedia,r2PreviewPathIsValid,isUuid} from '../services/mediaPreviewPaths.js';
// Call ONLY after an authorized, session-scoped gallery/media lookup.
// Never accept an arbitrary path or provider from HTTP parameters.
export async function signAuthorizedGalleryAsset(db,item,gallery,asset,{openStorage=openR2Storage}={}){
  if(!asset||!item||!gallery||!isUuid(item.media_id)||!isUuid(item.gallery_id)||!isUuid(item.photographer_id)||item.gallery_id!==gallery.gallery_id||
     item.photographer_id!==gallery.photographer_id)return null;
  const original=asset.path===item.storage_path&&originalPathIsValid(asset.path,item.photographer_id,item.gallery_id);
  const preview=item.media_type==='image'&&asset.path===item.thumbnail_path&&(item.storage_provider==='r2'?r2PreviewPathIsValid(asset.path,item.photographer_id,item.gallery_id,item.media_id):asset.path===previewPathForMedia(item.photographer_id,item.gallery_id,item.media_id));
  if(!original&&!preview)return null;
  const seconds=Math.min(asset.expiresIn??60,original?60:300);
  if(item.storage_provider==='r2'){
    let storage;
    try{
      storage=await openStorage();
      const result=await storage.signRead({category:'gallery',key:asset.path},{expiresIn:seconds});
      return result.url??null;
    }catch{return null;}
    finally{storage?.close();}
  }
  if(item.storage_provider!==undefined&&item.storage_provider!=='supabase')return null;
  const {data,error}=await db.storage.from('client-media').createSignedUrl(asset.path,asset.expiresIn??60);
  return error?null:data?.signedUrl??null;
}
