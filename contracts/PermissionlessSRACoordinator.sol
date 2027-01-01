// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.28;

struct Receipt {
    address payer;
    address operator;
    address orchestrator;
    uint256 gross;
}

/// @dev Trust boundary. Only finalized, eligible payments may name a nonzero payer.
/// A missing key or incomplete history must return the zero struct or revert.
interface IFinalizedReceipts {
    function settlement(uint256 quarter, bytes32 key) external view returns (Receipt memory);
}

/// @notice Shadow coordinator. No authority to write to f02. The registry uses
/// the sender as its wallet. All deposits are in native base units.
contract PermissionlessSRACoordinator {
    uint256 public constant SCALE = 1e18;
    uint256 public constant LIMIT = 64;
    uint256 public constant QUARTER = 262974;
    uint256 public constant POST = 8640;

    error InvalidInput();
    error WrongPhase();
    error Ineligible();
    error Duplicate();
    error Unproven();
    error TransferFailed();

    event Registered(address indexed wallet, uint256 bond);
    event ExitAnnounced(address indexed wallet, uint256 unlockEpoch);
    event Exited(address indexed wallet);
    event EvaluatorBalance(address indexed evaluator, uint256 balance);
    event Report(uint256 indexed quarter, address indexed evaluator, bytes32 digest);
    event Committed(uint256 indexed quarter, bytes32 root, uint256[] volumes);
    event Challenged(uint256 indexed quarter, address indexed challenger, bytes32 key, bool omission);
    event Resolved(uint256 indexed quarter, address indexed challenger, uint256 penalty);
    event Finalized(uint256 indexed quarter, Outcome outcome);

    enum Outcome { Computed, HeldZeroVolume, HeldNoQuorum, HeldMismatch }

    IFinalizedReceipts public immutable source;
    uint256 public immutable minBond;
    uint256 public immutable cooldownEpochs;
    uint256 public immutable disputeWindowEpochs;
    uint256 public quarter = 1;
    uint256 public closeEpoch;

    address[] public registry;
    mapping(address => uint256) public bond;
    mapping(address => uint256) public exitEpoch;
    mapping(address => uint256) public credit;

    address[3] public evaluators;
    mapping(address => uint256) public evaluatorBond;
    bytes32[3] public votes;
    bytes32 public commitment;
    bytes32 public receiptRoot;
    uint256[] private proposed;
    address public challenger;

    // Last verified map is independent of later registry changes and holds.
    address[] private wallets;
    uint256[] private shares;

    constructor(
        address initialWallet,
        address[3] memory panel,
        IFinalizedReceipts receipts,
        uint256 minimum,
        uint64 firstClose,
        uint64 cooldown,
        uint64 window
    ) {
        if (initialWallet == address(0) || address(receipts).code.length == 0 || minimum == 0
            || firstClose <= block.number || cooldown == 0 || window == 0 || window > 86400) revert InvalidInput();
        for (uint256 i; i < 3; ++i) {
            if (panel[i] == address(0) || panel[i] == panel[(i + 1) % 3]) revert InvalidInput();
        }
        evaluators = panel;
        source = receipts;
        minBond = minimum;
        closeEpoch = firstClose;
        cooldownEpochs = cooldown;
        disputeWindowEpochs = window;
        wallets.push(initialWallet);
        shares.push(SCALE);
    }

    /// @dev The roster and all collateral are frozen from close through finalization.
    modifier beforeClose() {
        if (block.number >= closeEpoch) revert WrongPhase();
        _;
    }

    function register() external payable beforeClose {
        if (msg.value < minBond || registry.length == LIMIT) revert Ineligible();
        if (bond[msg.sender] != 0) revert Duplicate();
        bond[msg.sender] = msg.value;
        registry.push(msg.sender);
        emit Registered(msg.sender, msg.value);
    }

    function announceExit() external {
        if (bond[msg.sender] == 0 || exitEpoch[msg.sender] != 0) revert Ineligible();
        exitEpoch[msg.sender] = block.number + cooldownEpochs;
        emit ExitAnnounced(msg.sender, exitEpoch[msg.sender]);
    }

    function unbond() external beforeClose {
        uint256 unlock = exitEpoch[msg.sender];
        if (unlock == 0 || block.number < unlock) revert Ineligible();
        credit[msg.sender] += bond[msg.sender];
        delete bond[msg.sender];
        delete exitEpoch[msg.sender];
        // Stable removal preserves tie order for every surviving registration.
        uint256 i;
        while (registry[i] != msg.sender) ++i;
        for (; i + 1 < registry.length; ++i) registry[i] = registry[i + 1];
        registry.pop();
        emit Exited(msg.sender);
    }

    function bondEvaluator() external payable beforeClose {
        _seat();
        if (msg.value < minBond || evaluatorBond[msg.sender] != 0) revert Ineligible();
        evaluatorBond[msg.sender] = msg.value;
        emit EvaluatorBalance(msg.sender, msg.value);
    }

    function releaseEvaluatorBond() external beforeClose {
        uint256 amount = evaluatorBond[msg.sender];
        if (amount == 0) revert Ineligible();
        credit[msg.sender] += amount;
        delete evaluatorBond[msg.sender];
        emit EvaluatorBalance(msg.sender, 0);
    }

    function claim() external {
        uint256 amount = credit[msg.sender];
        if (amount == 0) revert Ineligible();
        delete credit[msg.sender];
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function _seat() private view returns (uint256) {
        for (uint256 i; i < 3; ++i) if (evaluators[i] == msg.sender) return i;
        revert Ineligible();
    }

    function deadline() public view returns (uint256) {
        return closeEpoch + POST + disputeWindowEpochs;
    }

    function registryHash() public view returns (bytes32) {
        return keccak256(abi.encode(registry));
    }

    function submitReport(uint256 q, bytes32 roster, bytes32 root, uint256[] calldata volumes) external {
        if (q != quarter || block.number < closeEpoch || block.number >= closeEpoch + POST) revert WrongPhase();
        uint256 seat = _seat();
        if (votes[seat] != 0) revert Duplicate();
        for (uint256 i; i < 3; ++i) if (evaluatorBond[evaluators[i]] < minBond) revert Ineligible();
        if (roster != registryHash() || root == 0 || volumes.length != registry.length) revert InvalidInput();
        for (uint256 i; i < volumes.length; ++i) {
            if (volumes[i] > type(uint256).max / SCALE) revert InvalidInput();
        }
        bytes32 digest = keccak256(abi.encode(block.chainid, address(this), q, roster, root, volumes));
        votes[seat] = digest;
        emit Report(q, msg.sender, digest);
        for (uint256 i; i < 3; ++i) {
            if (i != seat && votes[i] == digest && commitment == 0) {
                commitment = digest;
                receiptRoot = root;
                proposed = volumes;
                emit Committed(q, root, volumes);
                break;
            }
        }
    }

    function proposal() public view returns (uint256[] memory raw, uint256[] memory effective) {
        raw = proposed;
        effective = proposed;
        for (uint256 i; i < raw.length; ++i) {
            if (bond[registry[i]] < minBond) effective[i] = 0;
        }
    }

    function activeMap() external view returns (address[] memory, uint256[] memory) {
        return (wallets, shares);
    }

    /// @notice Prove the reported leaf (all zero for absence) and compare it with
    /// the independent settlement record. Invalid or unavailable evidence reverts
    /// atomically. No verdict depends on a timeout or a later external callback.
    function openChallenge(uint256 q, bytes32 key, Receipt calldata reported, bytes32[256] calldata siblings)
        external payable
    {
        if (q != quarter || block.number < closeEpoch + POST || block.number >= deadline()) revert WrongPhase();
        if (msg.value != minBond || commitment == 0 || challenger != address(0)) revert Ineligible();
        bool omission = reported.payer == address(0);
        if (omission && (reported.gross != 0 || reported.operator != address(0)
            || reported.orchestrator != address(0))) revert InvalidInput();
        bytes32 leaf = omission ? bytes32(0) : keccak256(abi.encode(q, key, reported));
        bytes32 node = leaf;
        for (uint256 i; i < 256; ++i) {
            node = ((uint256(key) >> i) & 1) == 0
                ? keccak256(abi.encode(node, siblings[i]))
                : keccak256(abi.encode(siblings[i], node));
        }
        if (node != receiptRoot) revert Unproven();
        Receipt memory actual = source.settlement(q, key);
        if (actual.payer == address(0) || leaf == keccak256(abi.encode(q, key, actual))) revert Unproven();
        challenger = msg.sender;
        emit Challenged(q, msg.sender, key, omission);
    }

    /// @notice Anyone can close an elapsed quarter. Only a proven contradiction
    /// forfeits collateral, and only the signers of that exact report pay.
    function finalize() external returns (Outcome outcome) {
        if (block.number < deadline()) revert WrongPhase();
        if (challenger != address(0)) {
            uint256 penalty;
            for (uint256 i; i < 3; ++i) {
                if (votes[i] != commitment) continue;
                address signer = evaluators[i];
                penalty += minBond;
                evaluatorBond[signer] -= minBond;
                emit EvaluatorBalance(signer, evaluatorBond[signer]);
            }
            credit[challenger] += minBond + penalty;
            emit Resolved(quarter, challenger, penalty);
            outcome = Outcome.HeldMismatch;
        } else if (commitment == 0) {
            outcome = Outcome.HeldNoQuorum;
        } else {
            (, uint256[] memory effective) = proposal();
            uint256[] memory next = computeShares(effective);
            if (next.length == 0) {
                outcome = Outcome.HeldZeroVolume;
            } else {
                wallets = registry;
                shares = next;
                outcome = Outcome.Computed;
            }
        }
        emit Finalized(quarter, outcome);
        delete challenger;
        delete votes;
        delete commitment;
        delete receiptRoot;
        delete proposed;
        ++quarter;
        closeEpoch += QUARTER;
    }

    /// @return Empty for a zero total, the signal to keep the previous map.
    function computeShares(uint256[] memory volumes) public pure returns (uint256[] memory) {
        (uint256[] memory result,,) = splitDetails(volumes);
        return result;
    }

    /// @notice Expose all rounding decisions for deterministic receipt replay.
    function splitDetails(uint256[] memory volumes)
        public pure returns (uint256[] memory result, uint256[] memory remainders, uint256[] memory winners)
    {
        uint256 n = volumes.length;
        if (n > LIMIT) revert InvalidInput();
        uint256 total;
        for (uint256 i; i < n; ++i) total += volumes[i];
        if (total == 0) return (new uint256[](0), new uint256[](0), new uint256[](0));
        result = new uint256[](n);
        remainders = new uint256[](n);
        uint256[] memory order = new uint256[](n);
        uint256 spare = SCALE;
        for (uint256 i; i < n; ++i) {
            uint256 scaled = volumes[i] * SCALE;
            result[i] = scaled / total;
            remainders[i] = scaled % total;
            spare -= result[i];
            // Stable descending insertion, bounded by the 64-wallet f02 limit.
            uint256 j = i;
            while (j > 0 && remainders[order[j - 1]] < remainders[i]) {
                order[j] = order[j - 1];
                --j;
            }
            order[j] = i;
        }
        winners = new uint256[](spare);
        for (uint256 i; i < spare; ++i) {
            winners[i] = order[i];
            ++result[order[i]];
        }
    }
}
