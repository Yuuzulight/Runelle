import sys


def read_note():
    return 'Hello, Runelle!'


sys.stdout.buffer.write((read_note() + '\n').encode('utf-8'))
