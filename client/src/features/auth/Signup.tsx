import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Mail, Lock, User as UserIcon, Eye, EyeOff, Check, X } from 'lucide-react';
import { api } from '../../lib/api';
import { setAuth } from '../../lib/auth';
import { User } from '../../lib/types';
import { onboardingEngine } from '../../lib/onboardingEngine';
import { Card } from '../../components/ui/Card';
import { Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { useToast } from '../../hooks/useToast';

interface SignupProps {
  onAuth: (user: User) => void;
}

export default function Signup({ onAuth }: SignupProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [terms, setTerms] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  const navigate = useNavigate();

  // Password requirements state
  const [requirements, setRequirements] = useState({
    length: false,
    number: false,
    uppercase: false,
    special: false,
  });

  useEffect(() => {
    setRequirements({
      length: password.length >= 8,
      number: /\d/.test(password),
      uppercase: /[A-Z]/.test(password),
      special: /[^A-Za-z0-9]/.test(password),
    });
  }, [password]);

  // Calculate password strength score (0-4)
  const strengthScore = Object.values(requirements).filter(Boolean).length;

  const getStrengthLabel = () => {
    if (password.length === 0) return { label: 'Empty', text: 'text-bb-text-muted', color: undefined as any };
    if (strengthScore <= 1) return { label: 'Weak bestie 🥱', text: 'text-bb-coral', color: 'coral' as const };
    if (strengthScore <= 3) return { label: 'Getting there ✨', text: 'text-bb-violet', color: 'violet' as const };
    return { label: 'Unbreakable! 💖', text: 'text-bb-lime', color: 'lime' as const };
  };

  const strength = getStrengthLabel();

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (strengthScore < 4) {
      setError('Password is too weak, bestie! Complete the checklist.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match! 💀');
      return;
    }
    if (!terms) {
      setError('You need to agree to terms to secure the bag 💼');
      return;
    }

    setLoading(true);
    setError('');

    try {
      // Create user (don't ask for allowance yet, onboarding handles it)
      const data = await api.signup({
        email,
        password,
        name,
        monthlyAllowance: 0,
      });

      // Clear any stale local storage for a different user ID to prevent inheriting old user data
      onboardingEngine.clearUserData(data.user.id, email);
      if (!data.user.isOnboarded && !data.user.monthlyAllowance) {
        onboardingEngine.setCompleted(data.user.id, false);
      }

      setAuth(data.token, data.user);
      toast.success('Account created! ✨');
      navigate('/onboarding');
      onAuth(data.user);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Signup failed 🫠';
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
          <span className="text-bb-lime mr-2 sm:mr-2.5">Create</span><span className="text-bb-violet">Account</span>
        </h2>
        <p className="text-[10px] text-bb-text-muted font-mono uppercase tracking-wider">
          Ready to save for something awesome?
        </p>
      </div>

      <form onSubmit={handleSignup} className="space-y-4">
        <Input
          type="text"
          label="Your Name"
          placeholder="what do your friends call you?"
          value={name}
          onChange={(e) => setName(e.target.value)}
          leftIcon={<UserIcon size={16} />}
          required
        />

        <Input
          type="email"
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

        {/* Password Strength Meter */}
        {password.length > 0 && (
          <div className="space-y-2">
            <div className="flex justify-between items-center text-[10px] font-bold font-mono">
              <span className="text-bb-text-muted">PASSWORD STRENGTH</span>
              <span className={strength.text}>{strength.label}</span>
            </div>
            {/* ProgressBar primitive replacing the custom 4-segment div */}
            <ProgressBar
              percentage={strengthScore * 25}
              color={strength.color}
              height={8}
            />

            {/* Checklist */}
            <div className="grid grid-cols-2 gap-1.5 pt-1 text-[10px] font-mono text-bb-text-muted">
              <div className="flex items-center gap-1">
                {requirements.length ? <Check size={10} className="text-bb-lime" /> : <X size={10} className="text-bb-coral" />}
                <span className={requirements.length ? 'text-bb-text-secondary' : ''}>Min 8 characters</span>
              </div>
              <div className="flex items-center gap-1">
                {requirements.uppercase ? <Check size={10} className="text-bb-lime" /> : <X size={10} className="text-bb-coral" />}
                <span className={requirements.uppercase ? 'text-bb-text-secondary' : ''}>1 Uppercase letter</span>
              </div>
              <div className="flex items-center gap-1">
                {requirements.number ? <Check size={10} className="text-bb-lime" /> : <X size={10} className="text-bb-coral" />}
                <span className={requirements.number ? 'text-bb-text-secondary' : ''}>1 Number</span>
              </div>
              <div className="flex items-center gap-1">
                {requirements.special ? <Check size={10} className="text-bb-lime" /> : <X size={10} className="text-bb-coral" />}
                <span className={requirements.special ? 'text-bb-text-secondary' : ''}>1 Special character</span>
              </div>
            </div>
          </div>
        )}

        <div className="relative">
          <Input
            type={showConfirmPassword ? 'text' : 'password'}
            label="Confirm Password"
            placeholder="••••••••"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            leftIcon={<Lock size={16} />}
            rightIcon={
              <button
                type="button"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                className="focus:outline-none hover:text-bb-text-primary transition-colors cursor-pointer"
                aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
              >
                {showConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            }
            required
          />
        </div>

        <label className="flex items-start gap-2.5 text-xs text-bb-text-muted font-semibold cursor-pointer select-none pt-1">
          <input
            type="checkbox"
            checked={terms}
            onChange={(e) => setTerms(e.target.checked)}
            className="w-4 h-4 rounded-bb-xs border-2 border-bb-border bg-bb-surface accent-bb-violet focus:outline-none focus:ring-2 focus:ring-bb-violet mt-0.5"
            required
          />
          <span>I agree to keep it real and budget wisely 🤞</span>
        </label>

        {error && (
          <div className="p-3 rounded-bb-xs bg-bb-coral border-2 border-black text-xs text-bb-coral-fg font-medium">
            {error}
          </div>
        )}

        <Button type="submit" loading={loading} className="w-full mt-2">
          create account
        </Button>
      </form>

      <div className="mt-6 text-center">
        <Link to="/login">
          <span className="text-xs font-semibold text-bb-text-muted hover:text-bb-text-primary transition-colors">
            Already have an account? <span className="text-bb-violet hover:text-bb-lime">Sign in</span>
          </span>
        </Link>
      </div>
    </Card>
  );
}
