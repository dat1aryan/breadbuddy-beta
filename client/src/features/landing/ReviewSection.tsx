import { useState, type FormEvent } from 'react';
import { Star, Send, Mail, CheckCircle2 } from 'lucide-react';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { api } from '../../lib/api';

const REVIEW_EMAIL = 'breadbuddy4u@gmail.com';

export function ReviewSection() {
  const [name, setName] = useState('');
  const [rating, setRating] = useState(5);
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const trimmedName = name.trim();
  const trimmedMessage = message.trim();

  const clearFeedback = () => {
    if (successMessage) setSuccessMessage('');
    if (errorMessage) setErrorMessage('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (trimmedMessage.length < 3 || submitting) return;

    setSubmitting(true);
    setSuccessMessage('');
    setErrorMessage('');

    try {
      const res = await api.submitReview({
        name: trimmedName,
        rating,
        message: trimmedMessage,
        website,
      });
      setSuccessMessage(res.message || 'Review sent — thanks for sharing!');
      setName('');
      setRating(5);
      setMessage('');
      setWebsite('');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not send review. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="py-16 md:py-24 px-6 max-w-3xl mx-auto border-t border-white/5">
      <div className="text-center mb-10 space-y-3">
        <h2 className="text-xs font-mono uppercase tracking-wider text-bb-lime font-bold">
          Share Your Vibe
        </h2>
        <h3 className="text-3xl font-black tracking-tight text-bb-text-primary">
          Drop a review.
        </h3>
        <p className="text-xs sm:text-sm text-white/55 font-sans">
          Share your honest thoughts or feature ideas. We read every single one.
        </p>
      </div>

      <Card className="p-5 sm:p-6 border-white/5">
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Honeypot field for basic bot protection */}
          <input
            type="text"
            name="website"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
            className="hidden"
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
          />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                clearFeedback();
              }}
              placeholder="Your name (optional)"
              maxLength={60}
              className="flex-1 px-3.5 py-2.5 bg-bb-bg border-2 border-bb-border rounded-bb-sm text-xs text-bb-text-primary placeholder:text-bb-text-muted outline-none focus:border-bb-lime transition-colors select-text"
            />

            <div
              className="flex items-center gap-1 shrink-0"
              role="radiogroup"
              aria-label="Rating"
            >
              {[1, 2, 3, 4, 5].map((star) => {
                const active = star <= rating;
                return (
                  <button
                    key={star}
                    type="button"
                    role="radio"
                    aria-checked={star === rating}
                    aria-label={`Rate ${star} out of 5`}
                    onClick={() => {
                      setRating(star);
                      clearFeedback();
                    }}
                    className="p-1 transition-transform hover:scale-110 cursor-pointer"
                  >
                    <Star
                      size={16}
                      className={active ? 'text-toxic-lime' : 'text-white/20'}
                      fill={active ? 'currentColor' : 'none'}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          <textarea
            rows={3}
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              clearFeedback();
            }}
            placeholder="Write your review..."
            maxLength={1000}
            className="w-full px-3.5 py-2.5 bg-bb-bg border-2 border-bb-border rounded-bb-sm text-xs text-bb-text-primary placeholder:text-bb-text-muted outline-none focus:border-bb-lime transition-colors resize-none select-text"
          />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-2 text-xs font-mono text-white/45 min-w-0">
              <Mail size={13} className="shrink-0 text-bb-lime/80" />
              <span className="truncate">{REVIEW_EMAIL}</span>
            </div>

            <Button
              type="submit"
              size="sm"
              loading={submitting}
              disabled={submitting || trimmedMessage.length < 3}
              leftIcon={<Send size={13} />}
              className="self-start sm:self-auto"
            >
              send review
            </Button>
          </div>

          {successMessage && (
            <p className="flex items-center gap-1.5 text-[11px] font-mono text-bb-lime/90 pt-1">
              <CheckCircle2 size={13} className="shrink-0" />
              <span>{successMessage}</span>
            </p>
          )}

          {errorMessage && (
            <p className="text-[11px] font-mono text-bb-coral pt-1">
              {errorMessage}
            </p>
          )}
        </form>
      </Card>
    </section>
  );
}
