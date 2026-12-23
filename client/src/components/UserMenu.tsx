import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export default function UserMenu() {
  const { user, logout, bound } = useAuth();
  const [error,setError]=useState('');
  async function signOut(localOnly=false) {
    try { await logout(localOnly);setError(''); }
    catch { setError('Sign-out could not be confirmed. Refresh and try again.'); }
  }

  if (!user) {
    return (
      <div className="user-menu">
        <Link to="/login" className="btn btn-sm">Log in</Link>
        <Link to="/signup" className="btn btn-sm btn-primary">Sign up</Link>
      </div>
    );
  }

  return (
    <div className="user-menu">
      <Link to={`/u/${user.username}`} className="user-name">
        {user.displayName}
      </Link>
      <div className="user-avatar">{user.displayName[0].toUpperCase()}</div>
      <button onClick={()=>void signOut()} className="btn btn-sm btn-ghost">Sign out</button>
      {bound && <a href="/api/auth/ideaflow?prompt=select_account">Switch account</a>}
      {bound && <button onClick={()=>void signOut(true)} className="btn btn-sm btn-ghost">Sign out of just this app</button>}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
