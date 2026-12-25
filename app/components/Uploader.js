import React, { useState } from "react";
import PropTypes from "prop-types";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { HolderOutlined, ScissorOutlined, UploadOutlined } from "@ant-design/icons";
import Form from "antd/es/form";
import Upload from "antd/es/upload";
import Button from "antd/es/button";
import Modal from "antd/es/modal";
import message from "antd/es/message";
import CropModal from "./CropModal.js";
import { fetchImage } from "../utilities/fetchImage.js";
import Messages from "../messages.json";
import "./Uploader.css";

const FormItem = Form.Item;
const messages = Messages["ru_RU"];

function sanitizeFiles(e) {
  // In antd 5, the event object structure has changed
  // e can be an event object or directly the file list
  const fileList = Array.isArray(e) ? e : e?.fileList || [];
  const file = e?.file;

  const MAX_SIZE = 10;
  const IMG_TYPES = ["image/jpeg", "image/jpg", "image/png"];
  const matchesType = (file) => IMG_TYPES.includes(file.type);
  const matchesSize = (file) => file.size / 1024 / 1024 <= MAX_SIZE;
  // `file` in `fileList` is not an instance of `File` so we check
  //  for `originFileObj` property instead
  const sanitizedFiles = fileList.filter(
    (file) => !file.originFileObj || (matchesType(file) && matchesSize(file))
  );

  if (file instanceof File && !matchesType(file)) {
    message.error(`Image must be of type(s) ${IMG_TYPES.join(", ")}!`);
  }
  if (file instanceof File && !matchesSize(file)) {
    message.error(`Image must be ${MAX_SIZE}Mb or smaller!`);
  }

  return sanitizedFiles;
}

function SortableItem({ id, onCrop, isCropLoading, children }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id });

  return (
    <div
      ref={setNodeRef}
      className={`uploader__item ${isDragging ? "uploader__item--dragging" : ""}`}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        className="uploader__handle"
        title={messages.gallery_reorder}
        {...attributes}
        {...listeners}
        aria-label={messages.gallery_reorder}
      >
        <HolderOutlined />
      </button>
      <div className="uploader__item-content">{children}</div>
      <Button
        type="text"
        className="uploader__crop"
        icon={<ScissorOutlined />}
        loading={isCropLoading}
        title={messages.gallery_crop}
        aria-label={messages.gallery_crop}
        onClick={onCrop}
      />
    </div>
  );
}

SortableItem.propTypes = {
  id: PropTypes.string.isRequired,
  onCrop: PropTypes.func.isRequired,
  isCropLoading: PropTypes.bool,
  children: PropTypes.node
};

// `sourceFile` keeps the original so that the photo can be cropped again from scratch.
// Leaving out `thumbUrl` makes antd generate a new thumbnail.
function applyCrop(file, source, croppedFile) {
  const savedImage = file.originFileObj ? file.savedImage : file;

  if (!savedImage) {
    const { thumbUrl, ...rest } = file;
    return { ...rest, originFileObj: croppedFile, sourceFile: source };
  }

  // The whole photo was selected, so there is nothing to change
  if (croppedFile === source) return savedImage;

  // A crop of a saved photo is uploaded as a new photo, and `uid` is its file name in storage.
  // `savedImage` stays in the recipe until then.
  const uid = file.savedImage ? file.uid : `crop-${Date.now()}`;
  return {
    uid,
    name: `${uid}.${croppedFile.type === "image/png" ? "png" : "jpg"}`,
    type: croppedFile.type,
    size: croppedFile.size,
    originFileObj: croppedFile,
    sourceFile: source,
    savedImage
  };
}

// `fileList` and `onChange` are injected by the parent `FormItem`
function SortableUpload({ fileList = [], onChange, ...props }) {
  // Photo open in the crop dialog: { uid, source }, where `source` is the uncropped `File`
  const [cropping, setCropping] = useState(null);
  const [loadingUid, setLoadingUid] = useState(null);
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  function handleDragEnd({ active, over }) {
    if (!over || active.id === over.id) return;

    const from = fileList.findIndex((file) => file.uid === active.id);
    const to = fileList.findIndex((file) => file.uid === over.id);
    if (from < 0 || to < 0) return;

    onChange(arrayMove(fileList, from, to));
  }

  async function handleOpenCrop(file) {
    if (loadingUid) return;

    let source = file.sourceFile || file.originFileObj;

    if (!source) {
      setLoadingUid(file.uid);
      try {
        source = await fetchImage(file);
      } catch (err) {
        console.error("Error loading image for cropping:", err);
        message.error(messages.gallery_crop_load_error);
        return;
      } finally {
        setLoadingUid(null);
      }
    }

    setCropping({ uid: file.uid, source });
  }

  function handleCrop(croppedFile) {
    onChange(
      fileList.map((file) =>
        file.uid === cropping.uid ? applyCrop(file, cropping.source, croppedFile) : file
      )
    );
    setCropping(null);
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext
        items={fileList.map((file) => file.uid)}
        strategy={verticalListSortingStrategy}
      >
        <Upload
          {...props}
          fileList={fileList}
          onChange={onChange}
          itemRender={(node, file) => (
            <SortableItem
              id={file.uid}
              onCrop={() => handleOpenCrop(file)}
              isCropLoading={file.uid === loadingUid}
            >
              {node}
            </SortableItem>
          )}
        />
      </SortableContext>
      <CropModal file={cropping?.source} onCancel={() => setCropping(null)} onCrop={handleCrop} />
    </DndContext>
  );
}

SortableUpload.propTypes = {
  fileList: PropTypes.array,
  onChange: PropTypes.func
};

Uploader.propTypes = {
  gallery: PropTypes.array.isRequired
};

export default function Uploader({ gallery }) {
  const [previewImage, setPreviewImage] = useState(null);
  const [previewVisible, setPreviewVisible] = useState(false);

  function handlePreview(file) {
    // We need to upload the file first to get `file.url`
    // in order to preview large size
    setPreviewImage(file.url || file.thumbUrl);
    setPreviewVisible(true);
  }

  function handleCancel() {
    setPreviewVisible(false);
  }

  return (
    <div className="uploader">
      <FormItem
        name="gallery"
        valuePropName="fileList"
        initialValue={gallery}
        getValueFromEvent={sanitizeFiles}
      >
        <SortableUpload
          listType="picture"
          onPreview={handlePreview}
          beforeUpload={() => false}
          multiple
        >
          <Button size="large">
            <UploadOutlined /> {messages.upload_button}
          </Button>
        </SortableUpload>
      </FormItem>
      <Modal
        width="82%"
        footer={null}
        open={previewVisible}
        styles={{ body: { textAlign: "center" } }}
        onCancel={handleCancel}
      >
        <img alt="example" style={{ maxWidth: "100%" }} src={previewImage} />
      </Modal>
    </div>
  );
}
