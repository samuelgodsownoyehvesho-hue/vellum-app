import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, ArrowLeft, Download } from 'lucide-react';
import { startVerifiedDownload } from '../utils/download';

interface Props {
  md5: string;
  ext: string;
  title: string;
  onBack: () => void;
  onToast?: (message: string, tone?: 'info' | 'warn' | 'error') => void;
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ReaderErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(err: Error): State {
    return {
      hasError: true,
      message: err?.message || 'Unexpected rendering error in document markup.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Reader render failure:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6">
          <div className="liquid-glass max-w-md w-full rounded-2xl p-6 sm:p-8 text-center">
            <div className="relative z-10 flex flex-col items-center">
              <AlertTriangle className="w-10 h-10 text-amber-300 mb-3" aria-hidden="true" />
              <h1 className="font-display text-xl font-semibold text-white">
                Unable to Render This Edition In-Browser
              </h1>
              <p className="mt-2 text-xs text-zinc-300 leading-relaxed">
                {this.state.message}
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <a
                  href={`/api/file/${this.props.md5}.${this.props.ext}?dl=1`}
                  download={`${this.props.title}.${this.props.ext}`}
                  onClick={(e) => {
                    e.preventDefault();
                    void startVerifiedDownload({
                      md5: this.props.md5,
                      ext: this.props.ext,
                      title: this.props.title,
                      onToast: this.props.onToast,
                    });
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 text-xs font-semibold"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  <span>Download {this.props.ext.toUpperCase()} Instead</span>
                </a>
                <button
                  type="button"
                  onClick={this.props.onBack}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-medium"
                >
                  <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                  <span>Return to Library</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
