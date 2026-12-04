import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/authStore';
import AccountReadiness from './AccountReadiness';

export default function ProtectedRoute() {
  const { user, profile, status } = useAuth();
  const location = useLocation();
  if(status==='signed_out')return <Navigate to="/login" state={{from:location}} replace />;
  if(status!=='ready'||!user||profile?.user_id!==user.id)return <AccountReadiness />;
  return <Outlet key={user.id} />;
}
