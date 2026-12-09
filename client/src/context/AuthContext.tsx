import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react';
import { api, type AuthUser } from '../api';

interface AuthContextType {
  user: AuthUser | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  signup: (username: string, password: string, displayName: string) => Promise<void>;
  sampleLogin: (username: string) => Promise<void>;
  logout: (localOnly?: boolean) => Promise<void>;
  bound: boolean;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [marker,setMarker] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('listwise_token');
    if (!token && import.meta.env.VITE_LISTWISE_STAGING_ID!=='1') {
      setLoading(false);
      return;
    }
    api.getMe()
      .then(({user,logoutMarker,autoSignIn}) => {
        setUser(user);setMarker(logoutMarker || '');
        if (!user && autoSignIn && !token && window.top === window.self && !['/login','/signup'].includes(location.pathname)) {
          location.replace('/api/auth/ideaflow?silent=1&next='+encodeURIComponent(location.pathname+location.search+location.hash));
        }
      })
      .catch(() => localStorage.removeItem('listwise_token'))
      .finally(() => setLoading(false));
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const { token, user } = await api.login(username, password);
    localStorage.setItem('listwise_token', token);
    setUser(user);
  }, []);

  const signup = useCallback(async (username: string, password: string, displayName: string) => {
    const { token, user } = await api.signup(username, password, displayName);
    localStorage.setItem('listwise_token', token);
    setUser(user);
  }, []);

  const sampleLogin = useCallback(async (username: string) => {
    const { token, user } = await api.sampleLogin(username);
    localStorage.setItem('listwise_token', token);
    setUser(user);
  }, []);

  const logout = useCallback(async (localOnly = false) => {
    if(import.meta.env.VITE_LISTWISE_STAGING_ID==='1' && !localStorage.getItem('listwise_token')){
      const response=await fetch('/api/auth/logout'+(localOnly?'/local':''),{method:'POST',headers:{'x-listwise-session':marker}});
      if(!response.ok)throw Error('Sign-out could not be confirmed. Refresh and try again.');
    }
    setMarker('');
    localStorage.removeItem('listwise_token');
    setUser(null);
  }, [marker]);

  return (
    <AuthContext.Provider value={{ user, loading, login, signup, sampleLogin, logout, bound: Boolean(marker) }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
