import { useState, type FC } from 'react';
import { WORLD_META } from '../game/constants';
import type { HudSnapshot } from '../game/types';

interface MultiplayerPanelProps {
  hud: HudSnapshot;
  onRequestAlliance: (targetId: string) => void;
  onRespondAlliance: (fromId: string, accept: boolean) => void;
  onBreakAlliance: (targetId: string) => void;
  onLeaveRoom: () => void;
  onClose: () => void;
}

export const MultiplayerPanel: FC<MultiplayerPanelProps> = ({
  hud,
  onRequestAlliance,
  onRespondAlliance,
  onBreakAlliance,
  onLeaveRoom,
  onClose,
}) => {
  const [copied, setCopied] = useState(false);
  const mp = hud.multiplayer;
  const myId = mp.playerId;

  const incomingRequests = mp.pendingRequests.filter((r) => r.toId === myId);
  const allyCount = mp.players.filter((p) => p.id !== myId && p.isAlly).length;

  const handleCopyCode = async () => {
    if (!mp.roomCode) return;
    try {
      await navigator.clipboard.writeText(mp.roomCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted contexts
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="multiplayer-panel-title"
      data-testid="multiplayer-panel"
      className="fixed inset-0 z-30 flex items-center justify-center bg-[#0b0d11]/80 p-3 sm:p-5"
    >
      <div className="pixel-panel flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden p-4 sm:p-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#3a404d] pb-3">
          <div>
            <h2
              id="multiplayer-panel-title"
              className="text-lg font-bold tracking-wide text-[#f5ebd6] sm:text-xl"
            >
              PHÒNG CHƠI:{' '}
              <span
                data-testid="panel-room-code"
                className="font-pixel-mono text-[#ffd859]"
              >
                {mp.roomCode ?? '---'}
              </span>
            </h2>
            <p className="mt-0.5 text-[11px] text-[#b5ac9a]">
              {mp.players.length} người trong phòng · {allyCount} đồng minh
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyCode}
              className="pixel-btn min-h-[36px] cursor-pointer whitespace-nowrap bg-[#232934] px-3 py-1 text-xs font-bold text-[#f5ebd6] hover:bg-[#313948]"
            >
              {copied ? 'Đã sao chép' : 'Sao chép mã'}
            </button>
            <button
              type="button"
              data-testid="close-multiplayer-panel-btn"
              onClick={onClose}
              className="pixel-btn min-h-[36px] cursor-pointer whitespace-nowrap bg-[#1e232c] px-3 py-1 text-xs font-bold text-[#cfc6b4] hover:bg-[#2b323f]"
            >
              Đóng
            </button>
          </div>
        </div>

        {/* Rule note */}
        <div className="mt-3 border border-[#3a404d] bg-[#161a22] px-3 py-2 text-[11px] leading-relaxed text-[#cfc6b4]">
          <strong className="text-[#6ef29c]">Đồng minh</strong>: Không gây sát thương cho nhau &amp; cùng nhận thưởng khi đánh chung quái.{' '}
          <strong className="text-[#ff7a6b]">Đối địch</strong>: Có thể tấn công nhau bằng đòn đánh thường &amp; kỹ năng.
        </div>

        {/* Incoming Alliance Requests */}
        {incomingRequests.length > 0 && (
          <div className="mt-3 flex flex-col gap-2">
            <div className="text-xs font-bold tracking-wide text-[#ffd859]">
              LỜI MỜI LIÊN MINH ({incomingRequests.length})
            </div>
            {incomingRequests.map((req) => (
              <div
                key={req.fromId}
                className="flex items-center justify-between gap-2 border border-[#ffd859]/60 bg-[#242014] px-3 py-2"
              >
                <span className="truncate text-xs font-bold text-[#f5ebd6]">
                  {req.fromName} muốn lập liên minh với bạn
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`accept-ally-${req.fromId}`}
                    onClick={() => onRespondAlliance(req.fromId, true)}
                    className="pixel-btn min-h-[32px] cursor-pointer bg-[#2a5c3a] px-2.5 py-1 text-xs font-bold text-[#d8ffdf] hover:bg-[#357349]"
                  >
                    Chấp nhận
                  </button>
                  <button
                    type="button"
                    data-testid={`decline-ally-${req.fromId}`}
                    onClick={() => onRespondAlliance(req.fromId, false)}
                    className="pixel-btn min-h-[32px] cursor-pointer bg-[#2c2226] px-2.5 py-1 text-xs font-semibold text-[#d9b8be] hover:bg-[#3d2d33]"
                  >
                    Từ chối
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Player List */}
        <div className="mt-3 flex-1 overflow-y-auto pr-0.5">
          <div className="mb-1.5 text-xs font-bold tracking-wide text-[#cfc6b4]">
            NGƯỜI CHƠI TRONG PHÒNG
          </div>
          <div className="flex flex-col gap-2">
            {mp.players.map((p) => {
              const isSelf = p.id === myId;
              const isHost = p.id === mp.hostId;
              const outgoingPending = mp.pendingRequests.some(
                (r) => r.fromId === myId && r.toId === p.id
              );
              const incomingFromThis = mp.pendingRequests.some(
                (r) => r.fromId === p.id && r.toId === myId
              );
              const hpPct =
                p.maxHp > 0
                  ? Math.max(0, Math.min(100, Math.round((p.hp / p.maxHp) * 100)))
                  : 0;

              return (
                <div
                  key={p.id}
                  data-testid={`room-player-${p.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 border border-[#3c4250] bg-[#161a22] p-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-bold text-[#f5ebd6]">
                        {p.name}
                      </span>
                      {isHost && (
                        <span className="font-pixel-mono border border-[#d98736] bg-[#2a1f14] px-1.5 py-0.5 text-[10px] font-bold text-[#ffd859]">
                          CHỦ PHÒNG
                        </span>
                      )}
                      {isSelf ? (
                        <span className="font-pixel-mono border border-[#5bc2e8] bg-[#142530] px-1.5 py-0.5 text-[10px] font-bold text-[#8de2ff]">
                          BẠN
                        </span>
                      ) : p.isAlly ? (
                        <span className="font-pixel-mono border border-[#6ef29c] bg-[#142b1d] px-1.5 py-0.5 text-[10px] font-bold text-[#6ef29c]">
                          ĐỒNG MINH
                        </span>
                      ) : (
                        <span className="font-pixel-mono border border-[#ff7a6b] bg-[#2e1616] px-1.5 py-0.5 text-[10px] font-bold text-[#ff7a6b]">
                          ĐỐI ĐỊCH
                        </span>
                      )}
                    </div>

                    <div className="font-pixel-mono mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#b5ac9a]">
                      <span className="text-[#ffd859]">Cấp {p.level}</span>
                      <span>· {WORLD_META[p.worldId].shortName}</span>
                      <span>
                        · Máu {p.hp}/{p.maxHp}
                      </span>
                      <span>· Quái {p.kills}</span>
                    </div>

                    <div className="mt-1.5 h-1.5 w-full max-w-[200px] border border-[#0b0d11] bg-[#262b36]">
                      <div
                        className={`h-full ${
                          isSelf
                            ? 'bg-[#5bc2e8]'
                            : p.isAlly
                            ? 'bg-[#6ef29c]'
                            : 'bg-[#ff6e59]'
                        }`}
                        style={{ width: `${hpPct}%` }}
                      />
                    </div>
                  </div>

                  {!isSelf && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      {p.isAlly ? (
                        <button
                          type="button"
                          data-testid={`break-ally-${p.id}`}
                          onClick={() => onBreakAlliance(p.id)}
                          className="pixel-btn min-h-[34px] cursor-pointer whitespace-nowrap border-[#ff7a6b] bg-[#2e1818] px-2.5 py-1 text-xs font-bold text-[#ff9d91] hover:bg-[#3f2121]"
                        >
                          Hủy liên minh
                        </button>
                      ) : incomingFromThis ? (
                        <button
                          type="button"
                          onClick={() => onRespondAlliance(p.id, true)}
                          className="pixel-btn min-h-[34px] cursor-pointer whitespace-nowrap border-[#6ef29c] bg-[#1e422a] px-2.5 py-1 text-xs font-bold text-[#b8ffd0] hover:bg-[#2a5c3a]"
                        >
                          Chấp nhận
                        </button>
                      ) : outgoingPending ? (
                        <span className="border border-[#495060] bg-[#1d222c] px-2.5 py-1 text-[11px] font-semibold text-[#9ea8b8]">
                          Đã gửi lời mời
                        </span>
                      ) : (
                        <button
                          type="button"
                          data-testid={`invite-ally-${p.id}`}
                          onClick={() => onRequestAlliance(p.id)}
                          className="pixel-btn min-h-[34px] cursor-pointer whitespace-nowrap border-[#6ef29c] bg-[#1c3326] px-2.5 py-1 text-xs font-bold text-[#9cf5ba] hover:bg-[#264634]"
                        >
                          Mời liên minh
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="mt-4 flex items-center justify-between gap-2 border-t border-[#3a404d] pt-3">
          <button
            type="button"
            data-testid="leave-room-btn"
            onClick={onLeaveRoom}
            className="pixel-btn min-h-[40px] cursor-pointer whitespace-nowrap border-[#ff6b7a] bg-[#2e181c] px-4 py-2 text-xs font-bold text-[#ff9ea8] hover:bg-[#402227]"
          >
            Rời phòng
          </button>
          <button
            type="button"
            onClick={onClose}
            className="pixel-btn min-h-[40px] cursor-pointer whitespace-nowrap bg-[#d98736] px-5 py-2 text-xs font-bold text-[#14181f] hover:bg-[#e89b48]"
          >
            Tiếp tục chiến đấu
          </button>
        </div>
      </div>
    </div>
  );
};
