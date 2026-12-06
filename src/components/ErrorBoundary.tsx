import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { isDynamicImportError } from '../utils/lazyWithRetry';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  isChunkError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '', isChunkError: false };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const isChunkError = isDynamicImportError(error);
    return {
      hasError: true,
      isChunkError,
      message: isChunkError
        ? 'Versi baru Audixify sudah tersedia. Muat ulang halaman untuk memperbarui modul tampilan.'
        : error?.message || 'An unexpected interface error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Audixify UI boundary caught error:', error, info);
  }

  handleRecover = () => {
    if (this.state.isChunkError) {
      window.location.reload();
      return;
    }
    this.setState({ hasError: false, message: '', isChunkError: false });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen w-full flex items-center justify-center p-6 bg-[#EAEAE5] dark:bg-[#07080B] text-zinc-900 dark:text-zinc-100">
          <div className="max-w-md w-full rounded-[28px] ios-glass p-7 text-center space-y-4">
            <h1 className="font-display text-xl font-bold">
              {this.state.isChunkError ? 'Pembaruan Audixify Tersedia' : 'Playback view interrupted'}
            </h1>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{this.state.message}</p>
            <button
              type="button"
              onClick={this.handleRecover}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#FF4D2E] text-white text-sm font-semibold hover:bg-[#E63E21] active:scale-95 transition-transform"
            >
              <RefreshCw className="w-4 h-4" />
              <span>{this.state.isChunkError ? 'Muat Ulang Halaman' : 'Restore Audixify'}</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
