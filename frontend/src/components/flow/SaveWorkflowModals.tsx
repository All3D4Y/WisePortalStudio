import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  GitCompare,
  LogOut,
  Save,
  X,
} from 'lucide-react';
import { PreviewCompileResponse } from '../../types/studio';

// =====================================================================
// 1. Save Decision Modal: 비교보기 / 저장 / 취소
// =====================================================================

interface SaveDecisionModalProps {
  fileName: string;
  editCount: number;
  nodeCount: number;
  edgeCount: number;
  groupCount: number;
  saving: boolean;
  comparing: boolean;
  onCompare: () => void;
  onSave: () => void;
  onCancel: () => void;
}

export const SaveDecisionModal: React.FC<SaveDecisionModalProps> = ({
  fileName,
  editCount,
  nodeCount,
  edgeCount,
  groupCount,
  saving,
  comparing,
  onCompare,
  onSave,
  onCancel,
}) => (
  <div className="modal-backdrop" onClick={onCancel}>
    <div className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
      <div className="modal-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
          <Save size={16} style={{ color: 'var(--primary)' }} />
          변경사항 저장 · <span className="mono">{fileName}</span>
        </div>
        <button type="button" className="studio-btn is-icon" onClick={onCancel}>
          <X size={15} />
        </button>
      </div>
      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11, lineHeight: 1.5 }}>
        <div>현재 편집 내용을 저장하시겠습니까?</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <span className="pill pill-warn mono">변경 이력 {editCount}건</span>
          <span className="pill pill-muted mono">노드 {nodeCount}</span>
          <span className="pill pill-muted mono">분기 {edgeCount}</span>
          {groupCount > 0 && <span className="pill pill-chip mono">그룹 {groupCount}</span>}
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
          * 저장 전 <strong>비교보기</strong>로 Before / After 캔버스에서 실제 변경된 노드·속성·연결을 먼저 확인할 수 있습니다. (현재 읽기 전용 안전 모드로 로컬 초안에 저장됩니다.)
        </div>
      </div>
      <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
        <button type="button" className="studio-btn" disabled={saving || comparing} onClick={onCompare}>
          <GitCompare size={13} />
          {comparing ? '비교 생성 중...' : '비교보기'}
        </button>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="studio-btn" disabled={saving} onClick={onCancel}>
            취소
          </button>
          <button type="button" className="studio-btn is-primary" disabled={saving || comparing} onClick={onSave}>
            <Save size={13} />
            {saving ? '저장 중...' : '저장'}
          </button>
        </div>
      </div>
    </div>
  </div>
);

// =====================================================================
// 2. Save Compare Diff Modal: 저장 -> 바로 저장, 취소 -> 저장 알림창으로 복귀
// =====================================================================

interface SaveCompareModalProps {
  fileName: string;
  preview: PreviewCompileResponse;
  saving: boolean;
  onSave: () => void;
  onBackToDecision: () => void;
}

const DiffLinesViewer: React.FC<{ text: string }> = ({ text }) => {
  const lines = text.split('\n');
  return (
    <div className="code-console" style={{ flex: 1, margin: 0, padding: '8px 0', minHeight: 280 }}>
      {lines.map((line, i) => {
        const isAdd = line.startsWith('+') && !line.startsWith('+++');
        const isDel = line.startsWith('-') && !line.startsWith('---');
        const isHunk = line.startsWith('@@');
        return (
          <div
            key={i}
            style={{
              padding: '0 12px',
              background: isAdd
                ? 'rgba(16, 185, 129, 0.16)'
                : isDel
                ? 'rgba(244, 63, 94, 0.16)'
                : isHunk
                ? 'rgba(114, 101, 255, 0.18)'
                : 'transparent',
              color: isAdd ? '#6ee7b7' : isDel ? '#fda4af' : isHunk ? '#c4b5fd' : 'var(--console-fg)',
            }}
          >
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
};

export const SaveCompareModal: React.FC<SaveCompareModalProps> = ({
  fileName,
  preview,
  saving,
  onSave,
  onBackToDecision,
}) => {
  const [tab, setTab] = useState<'vxml' | 'xml'>('vxml');
  const diffText =
    tab === 'vxml'
      ? preview.vxml_diff || '원본 컴파일 VXML과 차이 없음'
      : preview.xml_diff || '원본 설계 XML과 차이 없음';

  return (
    <div className="modal-backdrop" onClick={onBackToDecision}>
      <div
        className="modal-card is-wide"
        style={{ width: 'min(92vw, 980px)', height: 'min(82vh, 680px)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
            <GitCompare size={16} style={{ color: 'var(--primary)' }} />
            저장 전 변경 비교 · <span className="mono">{fileName}</span>
            <span className={`pill ${preview.valid ? 'pill-ok' : 'pill-warn'}`} style={{ fontSize: 10.5 }}>
              {preview.valid ? (
                <>
                  <CheckCircle2 size={11} /> 컴파일 검증 통과
                </>
              ) : (
                <>
                  <AlertTriangle size={11} /> {preview.vxml_parse_error || '검증 주의'}
                </>
              )}
            </span>
          </div>
          <button type="button" className="studio-btn is-icon" onClick={onBackToDecision} title="저장 알림창으로 돌아가기">
            <X size={15} />
          </button>
        </div>

        <div
          className="modal-body"
          style={{ display: 'flex', flexDirection: 'column', gap: 10, overflow: 'hidden', padding: 14 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className={`studio-btn is-sm ${tab === 'vxml' ? 'is-primary' : ''}`}
              onClick={() => setTab('vxml')}
            >
              수정 VXML Diff
            </button>
            <button
              type="button"
              className={`studio-btn is-sm ${tab === 'xml' ? 'is-primary' : ''}`}
              onClick={() => setTab('xml')}
            >
              수정 XML Diff
            </button>
          </div>

          <DiffLinesViewer text={diffText} />
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <button type="button" className="studio-btn" disabled={saving} onClick={onBackToDecision}>
            <ArrowLeft size={13} />
            취소 (저장 알림창으로)
          </button>
          <button type="button" className="studio-btn is-primary" disabled={saving} onClick={onSave}>
            <Save size={13} />
            {saving ? '저장 중...' : '저장'}
          </button>
        </div>
      </div>
    </div>
  );
};

// =====================================================================
// 3. Exit Edit Mode Unsaved Changes Warning Modal
// =====================================================================

interface ExitEditConfirmModalProps {
  fileName: string;
  editCount: number;
  onDiscardAndExit: () => void;
  onCancel: () => void;
}

export const ExitEditConfirmModal: React.FC<ExitEditConfirmModalProps> = ({
  fileName,
  editCount,
  onDiscardAndExit,
  onCancel,
}) => (
  <div className="modal-backdrop" onClick={onCancel}>
    <div className="modal-card" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
      <div className="modal-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, color: 'var(--warn-fg)' }}>
          <AlertTriangle size={16} />
          저장하지 않은 변경사항
        </div>
        <button type="button" className="studio-btn is-icon" onClick={onCancel}>
          <X size={15} />
        </button>
      </div>
      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10, lineHeight: 1.55 }}>
        <div>
          <strong className="mono">{fileName}</strong>에 저장되지 않은 수정 내용({editCount}건)이 있습니다.
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
          저장하지 않고 조회 모드로 돌아가면 현재 수정 사항이 모두 초기화됩니다. 계속하시겠습니까?
        </div>
      </div>
      <div className="modal-footer">
        <button type="button" className="studio-btn" onClick={onCancel}>
          취소
        </button>
        <button
          type="button"
          className="studio-btn"
          style={{ background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-fg)' }}
          onClick={onDiscardAndExit}
        >
          <LogOut size={13} />
          저장하지 않고 나가기
        </button>
      </div>
    </div>
  </div>
);
