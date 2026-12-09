import pytest
import struct
from app.services.ds_client import (
    DsClient,
    ReadOnlyViolationError,
    build_download_packet,
    FILE_TYPE_ASCII,
    FILE_TYPE_BINARY,
)


def test_build_download_packet_xml():
    pkt = build_download_packet("vxml", "1-1.xml", FILE_TYPE_ASCII, scenario_code=1, server_code=0)
    assert pkt[0] == 0xA1
    (body_len,) = struct.unpack(">H", pkt[1:3])
    assert body_len == len(pkt) - 3
    assert pkt[3] == 0x16  # SCP_UPDOWN_REQUEST
    assert pkt[4] == 0x0C  # PTRF_DOWNLOAD_REQUEST
    assert pkt[5] == 0x01
    (sce_code, ftype, srv_code, path_len) = struct.unpack(">IBBH", pkt[6:14])
    assert sce_code == 1
    assert ftype == FILE_TYPE_ASCII
    assert srv_code == 0
    assert path_len == 4
    assert pkt[14:18] == b"vxml"
    (name_len,) = struct.unpack(">H", pkt[18:20])
    assert name_len == 7
    assert pkt[20:27] == b"1-1.xml"


def test_build_download_packet_vce():
    pkt = build_download_packet("sound/test", "hello.vce", FILE_TYPE_BINARY, scenario_code=0, server_code=0)
    assert pkt[0] == 0xA1
    (sce_code, ftype) = struct.unpack(">IB", pkt[6:11])
    assert sce_code == 0
    assert ftype == FILE_TYPE_BINARY


def test_ds_upload_blocked_in_milestone_1():
    from app.config import Settings

    client = DsClient(Settings(wise_read_only=True))
    with pytest.raises(ReadOnlyViolationError):
        client.upload_file("vxml", "1-1.xml", b"test")
