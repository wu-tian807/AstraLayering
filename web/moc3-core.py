"""Local, single-model Cubism Core bridge. The application supplies the library."""
import ctypes as ct
import json
import os
from pathlib import Path
import struct
import sys

V, I, U, F, S, P = ct.c_void_p, ct.c_int, ct.c_uint, ct.c_float, ct.c_char_p, ct.POINTER


def library():
    override = os.environ.get('ASTRA_CUBISM_CORE')
    if override:
        path = Path(override)
        if not path.is_absolute():
            raise ValueError('ASTRA_CUBISM_CORE 需要绝对路径')
    elif sys.platform == 'darwin':
        path = Path.home() / ('Library/Application Support/Steam/steamapps/common/VTube Studio/'
                              'VTubeStudio.app/Contents/PlugIns/Live2DCubismCore.bundle')
    elif sys.platform == 'win32':
        path = Path(os.environ.get('ProgramFiles(x86)', r'C:\Program Files (x86)')) / (
            'Steam/steamapps/common/VTube Studio/VTube Studio_Data/Plugins/x86_64/Live2DCubismCore.dll')
    else:
        path = None
    if path is None or not path.exists():
        raise ValueError('未找到本机 Cubism Core，请设置 ASTRA_CUBISM_CORE 后重新启动工作台')
    return ct.CDLL(str(path))


def aligned(size):
    block = ct.create_string_buffer(size + 64)
    return block, (ct.addressof(block) + 63) & ~63


def run(output):
    def send(data):
        output.write(struct.pack('<I', len(data)))
        output.write(data)
        output.flush()

    core = library()

    def call(name, result, types, *args):
        fn = getattr(core, 'csm' + name)
        fn.argtypes = types
        fn.restype = result
        return fn(*args)

    stream = sys.stdin.buffer
    size, = struct.unpack('<I', stream.read(4))
    storage, addr = aligned(size)
    if stream.readinto((ct.c_ubyte * size).from_address(addr)) != size:
        raise ValueError('MOC3 数据不完整')
    if not hasattr(core, 'csmHasMocConsistency') or not call('HasMocConsistency', I, [V, U], addr, size):
        raise ValueError('本机 Core 无法验证此 MOC3，请核对文件和运行库版本')
    moc = call('ReviveMocInPlace', V, [V, U], addr, size)
    if not moc:
        raise ValueError('本机 Core 无法载入此 MOC3')
    size = call('GetSizeofModel', U, [V], moc)
    if not 0 < size <= 256 * 1024 * 1024:
        raise ValueError('模型内存大小超出对照范围')
    model_storage, addr = aligned(size)
    model = call('InitializeModelInPlace', V, [V, V, U], moc, addr, size)
    if not model:
        raise ValueError('MOC3 初始化失败')

    def get(name, result):
        return call(name, result, [V], model)

    def mesh(name, dtype=I):
        return get('GetDrawable' + name, P(dtype))

    count = get('GetDrawableCount', I)
    n = get('GetParameterCount', I)
    ids = [s.decode() for s in mesh('Ids', S)[:count]]
    params = [s.decode() for s in get('GetParameterIds', P(S))[:n]]
    defaults = get('GetParameterDefaultValues', P(F))[:n]
    values = get('GetParameterValues', P(F))
    canvas, origin, ppu = (F * 2)(), (F * 2)(), F()
    call('ReadCanvasInfo', None, [V, P(F), P(F), P(F)], model, canvas, origin, ct.byref(ppu))
    vertices, indices, masks = mesh('VertexCounts'), mesh('IndexCounts'), mesh('MaskCounts')
    mask_ids, triangles, uv = mesh('Masks', P(I)), mesh('Indices', P(ct.c_ushort)), mesh('VertexUvs', P(F))
    textures, flags = mesh('TextureIndices'), mesh('ConstantFlags', ct.c_ubyte)
    drawables = [dict(id=ids[i], textureId=textures[i], flags=flags[i],
                      masks=[ids[j] for j in mask_ids[i][:masks[i]]] if masks[i] else [],
                      uvs=uv[i][:2 * vertices[i]], indices=triangles[i][:indices[i]]) for i in range(count)]
    send(json.dumps(dict(canvas=list(canvas), origin=list(origin), ppu=ppu.value, params=params,
                         drawables=drawables), separators=(',', ':'), allow_nan=False).encode())
    for line in stream:
        pose = json.loads(line)
        for i, key in enumerate(params):
            values[i] = pose.get(key, defaults[i])
        get('ResetDrawableDynamicFlags', None)
        get('UpdateModel', None)
        positions = mesh('VertexPositions', P(F))
        # Fixed layout per frame: opacity, render order, two RGBA arrays and XY vertices.
        chunks = [ct.string_at(mesh('Opacities', F), 4 * count), ct.string_at(mesh('RenderOrders'), 4 * count)]
        for name, default in [('MultiplyColors', 1), ('ScreenColors', 0)]:
            chunks.append(ct.string_at(mesh(name, F), 16 * count) if hasattr(core, 'csmGetDrawable' + name)
                          else struct.pack('<f', default) * (4 * count))
        # Keep the vertex buffer aligned. Visibility is independent of opacity.
        chunks.append(struct.pack(f'<{count}I', *mesh('DynamicFlags', ct.c_ubyte)[:count]))
        chunks.extend(ct.string_at(positions[i], 8 * vertices[i]) for i in range(count))
        send(b''.join(chunks))


if __name__ == '__main__':
    try:
        # Reserve a separate descriptor for packets. Native SDK version banners
        # and other writes to stdout must never become a frame length prefix.
        with os.fdopen(os.dup(sys.stdout.fileno()), 'wb') as output:
            os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
            run(output)
    except Exception as error:
        print(str(error), file=sys.stderr, flush=True)
        sys.exit(1)
