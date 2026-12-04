import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../context/authStore';
import AccountReadiness from './AccountReadiness';

export default function RoleRoute({allowedRole}) {
  const { user, profile, status }=useAuth();
  if(status==='signed_out')return <Navigate to="/login" replace />;
  if(status!=='ready'||!user||profile?.user_id!==user.id)return <AccountReadiness />;
  if(profile.role!==allowedRole)return <Navigate to={profile.role==='photographer'?'/photographer':'/client'} replace />;
  return <Outlet />;
}
