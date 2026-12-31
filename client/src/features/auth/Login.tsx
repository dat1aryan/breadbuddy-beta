import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Mail, Lock, Eye, EyeOff } from 'lucide-react';
import { api } from '../../lib/api';
import { setAuth } from '../../lib/auth';
import { User } from '../../lib/types';
import { onboardingEngine } from '../../lib/onboardingEngine';
import { Card } from '../../components/ui/Card';
import { Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';
import { useToast } from '../../hooks/useToast';

interface LoginProps {
  onAuth: (user: User) => void;
}

export default function Login({ onAuth }: LoginProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  const navigate = useNavigate();

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      setError('Please fill in all fields bestie 🫠');
      return;
    }

    setLoading(true);
    setError('');

    try {
      const data = await api.login({ email, password });
      setAuth(data.token, data.user);

      toast.success(`Welcome back, ${data.user.name}! ✨`);

      // Check if onboarding completed for this user using onboardingEngine
      const hasOnboarded = onboardingEngine.isCompleted(data.user.id, data.user);
      if (hasOnboarded) {
        navigate('/dashboard');
      } else {
        navigate('/onboarding');
      }
      onAuth(data.user);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Login failed, try again bestie 💀';
      setError(errMsg);
      toast.error(errMsg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card accent="lime" className="p-5 sm:p-8" glassy>
      <div className="text-center mb-6 space-y-2.5">
        <h2 className="text-2xl sm:text-3xl font-black tracking-tight leading-tight uppercase select-none">
          <span className="text-bb-violet mr-2 sm:mr-2.5">Welcome</span><span className="text-bb-lime">Back</span>
        </h2>
        <p className="text-[10px] text-bb-text-muted font-mono uppercase tracking-wider">
          Let's get your finances under control
        </p>
      </div>

      <form onSubmit={handleLogin} className="space-y-4">
        <Input
          type="email"
          className="login-email"
          autoComplete="username"
          label="Email Address"
          placeholder="your.email@campus.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          leftIcon={<Mail size={16} />}
          required
        />

        <div className="relative">
          <Input
            type={showPassword ? 'text' : 'password'}
            label="Password"
            placeholder="••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            leftIcon={<Lock size={16} />}
            rightIcon={
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="focus:outline-none hover:text-bb-text-primary transition-colors cursor-pointer"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            }
            required
          />
        </div>

        <div className="flex items-center justify-between pt-1">
          <label className="flex items-center gap-2 text-xs text-bb-text-muted font-semibold cursor-pointer select-none">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="w-4 h-4 rounded-bb-xs border-2 border-bb-border bg-bb-surface accent-bb-violet focus:outline-none focus:ring-2 focus:ring-bb-violet"
            />
            Remember Me
          </label>
          <Link to="/forgot-password">
            <span className="text-xs font-semibold text-bb-violet hover:text-bb-lime transition-colors">
              Forgot password?
            </span>
          </Link>
        </div>

        {error && (
          <div className="p-3 rounded-bb-xs bg-bb-coral border-2 border-black text-xs text-bb-coral-fg font-medium">
            {error}
          </div>
        )}

        <Button type="submit" loading={loading} className="w-full mt-2">
          sign in
        </Button>
      </form>

      <div className="mt-6 text-center">
        <Link to="/signup">
          <span className="text-xs font-semibold text-bb-text-muted hover:text-bb-text-primary transition-colors">
            Don't have an account? <span className="text-bb-lime">Sign up</span>
          </span>
        </Link>
      </div>
    </Card>
  );
}
